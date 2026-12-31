'use client'

import { useState, useCallback, useRef, useEffect } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { getApiErrorMessage } from '@/lib/utils/error-handler'
import { useTranslation } from '@/lib/hooks/use-translation'
import { sourceChatApi } from '@/lib/api/source-chat'
import {
  SourceChatSession,
  SourceChatMessage,
  SourceChatContextIndicator,
  CreateSourceChatSessionRequest,
  UpdateSourceChatSessionRequest
} from '@/lib/types/api'

// How long a stopped turn may take to be written server-side, and how often to
// look for it. The count of stored messages is the signal (see waitForSettlement).
const SETTLE_TIMEOUT_MS = 5000
const SETTLE_POLL_MS = 150

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

export function useSourceChat(sourceId: string) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const [currentSessionId, setCurrentSessionId] = useState<string | null>(null)
  const [messages, setMessages] = useState<SourceChatMessage[]>([])
  const [isStreaming, setIsStreaming] = useState(false)
  // Same as isStreaming, but readable from the session effect without re-running it
  const streamingRef = useRef(false)
  // Set while the user asked for a new chat. Without it the auto-select effect
  // would pull the most recent session straight back in.
  const newChatRef = useRef(false)
  // Bumped on every New chat. A session create that was already in flight must
  // not select its session once the user has cleared the thread again.
  const newChatGenerationRef = useRef(0)
  const [contextIndicators, setContextIndicators] = useState<SourceChatContextIndicator | null>(null)
  // A model picked before the first message, applied when that message creates
  // the session, the same way the notebook chat does it.
  const [pendingModelOverride, setPendingModelOverride] = useState<string | null>(null)
  const abortControllerRef = useRef<AbortController | null>(null)

  // Fetch sessions
  const { data: sessions = [], isLoading: loadingSessions, refetch: refetchSessions } = useQuery<SourceChatSession[]>({
    queryKey: ['sourceChatSessions', sourceId],
    queryFn: () => sourceChatApi.listSessions(sourceId),
    enabled: !!sourceId
  })

  // Fetch current session with messages
  const { data: currentSession, refetch: refetchCurrentSession } = useQuery({
    queryKey: ['sourceChatSession', sourceId, currentSessionId],
    queryFn: () => sourceChatApi.getSession(sourceId, currentSessionId!),
    enabled: !!sourceId && !!currentSessionId
  })

  // Update messages when session changes. Skipped while an answer is
  // streaming: the session can load mid-stream without the new messages, and
  // would hide them until the stream ends (#1391).
  useEffect(() => {
    if (currentSession?.messages && !streamingRef.current) {
      setMessages(currentSession.messages)
    }
    // Also clears the badge when the session goes away (deleted / switched).
    setContextIndicators(currentSession?.context_indicators ?? null)
  }, [currentSession])

  // Auto-select most recent session when sessions are loaded, unless the user
  // asked for a new chat.
  useEffect(() => {
    if (sessions.length > 0 && !currentSessionId && !newChatRef.current) {
      // Find most recent session (sessions are sorted by created date desc from API)
      const mostRecentSession = sessions[0]
      setCurrentSessionId(mostRecentSession.id)
    }
  }, [sessions, currentSessionId])

  // Create session mutation
  const createSessionMutation = useMutation({
    mutationFn: (data: Omit<CreateSourceChatSessionRequest, 'source_id'>) => 
      sourceChatApi.createSession(sourceId, data),
    onMutate: () => ({ newChatGeneration: newChatGenerationRef.current }),
    onSuccess: (newSession, _data, context) => {
      queryClient.invalidateQueries({ queryKey: ['sourceChatSessions', sourceId] })
      // A New chat pressed while this request was in flight wins.
      if (context?.newChatGeneration !== newChatGenerationRef.current) {
        return
      }
      newChatRef.current = false
      setCurrentSessionId(newSession.id)
      // The pending choice is now stored on the created session.
      setPendingModelOverride(null)
      toast.success(t('chat.sessionCreated'))
    },
    onError: (err: unknown) => {
      const error = err as { response?: { data?: { detail?: string } }, message?: string };
      toast.error(getApiErrorMessage(error.response?.data?.detail || error.message, (key) => t(key), 'apiErrors.failedToCreateSession'))
    }
  })

  // Update session mutation
  const updateSessionMutation = useMutation({
    mutationFn: ({ sessionId, data }: { sessionId: string, data: UpdateSourceChatSessionRequest }) =>
      sourceChatApi.updateSession(sourceId, sessionId, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['sourceChatSessions', sourceId] })
      queryClient.invalidateQueries({ queryKey: ['sourceChatSession', sourceId, currentSessionId] })
      toast.success(t('chat.sessionUpdated'))
    },
    onError: (err: unknown) => {
      const error = err as { response?: { data?: { detail?: string } }, message?: string };
      toast.error(getApiErrorMessage(error.response?.data?.detail || error.message, (key) => t(key), 'apiErrors.failedToUpdateSession'))
    }
  })

  // Delete session mutation
  const deleteSessionMutation = useMutation({
    mutationFn: (sessionId: string) => 
      sourceChatApi.deleteSession(sourceId, sessionId),
    onSuccess: (_, deletedId) => {
      // Drop it from the cached list right away, or the auto-select effect
      // opens the deleted session again before the refetch answers.
      queryClient.setQueryData<SourceChatSession[]>(
        ['sourceChatSessions', sourceId],
        (previous) => previous?.filter(session => session.id !== deletedId)
      )
      queryClient.invalidateQueries({ queryKey: ['sourceChatSessions', sourceId] })
      if (currentSessionId === deletedId) {
        setCurrentSessionId(null)
        setMessages([])
      }
      toast.success(t('chat.sessionDeleted'))
    },
    onError: (err: unknown) => {
      const error = err as { response?: { data?: { detail?: string } }, message?: string };
      toast.error(getApiErrorMessage(error.response?.data?.detail || error.message, (key) => t(key), 'apiErrors.failedToDeleteSession'))
    }
  })

  // Wait until a stopped turn has been persisted server-side. Stop only detaches
  // the client: the endpoint runs the turn to completion and saves the full
  // answer, so refetching before it is written would show a thread without it.
  const waitForSettlement = useCallback(async (sessionId: string, minMessages: number) => {
    const deadline = Date.now() + SETTLE_TIMEOUT_MS
    let latest: Awaited<ReturnType<typeof sourceChatApi.getSession>> | null = null
    while (Date.now() < deadline) {
      await sleep(SETTLE_POLL_MS)
      try {
        const session = await sourceChatApi.getSession(sourceId, sessionId)
        latest = session
        if ((session.messages?.length ?? 0) >= minMessages) return latest
      } catch {
        return latest
      }
    }
    return latest
  }, [sourceId])

  // After an abort that beat the acknowledgement, check whether the server stored
  // the question anyway. If it did, the turn is accepted and a retry would duplicate it.
  const reconciledAbort = useCallback(async (sessionId: string, baseline: number, message: string) => {
    try {
      const session = await sourceChatApi.getSession(sourceId, sessionId)
      const lastHuman = [...(session.messages ?? [])].reverse().find(m => m.type === 'human')
      if ((session.messages?.length ?? 0) > baseline && lastHuman?.content === message) {
        return session
      }
    } catch {
      // Treat an unreadable session as "not stored".
    }
    return null
  }, [sourceId])

  // Send message with streaming
  const sendMessage = useCallback(async (message: string, modelOverride?: string): Promise<boolean> => {
    // Mark streaming before any await (including session creation) so the
    // composer and session switcher stay disabled for the whole send (#1597).
    streamingRef.current = true
    setIsStreaming(true)
    // Created before the first await so Stop can abort the send at any point.
    const controller = new AbortController()
    abortControllerRef.current = controller
    const baseline = messages.length
    let sessionId = currentSessionId
    let accepted = false
    let aiStarted = false
    let userMessage: SourceChatMessage | null = null

    try {
      // Auto-create session if none exists
      if (!sessionId) {
        try {
          const defaultTitle = message.length > 30 ? `${message.substring(0, 30)}...` : message
          const newSession = await sourceChatApi.createSession(sourceId, {
            title: defaultTitle,
            model_override: pendingModelOverride ?? undefined
          })
          sessionId = newSession.id
          newChatRef.current = false
          setCurrentSessionId(sessionId)
          setPendingModelOverride(null)
          queryClient.invalidateQueries({ queryKey: ['sourceChatSessions', sourceId] })
        } catch (err: unknown) {
          const error = err as { response?: { data?: { detail?: string } }, message?: string };
          console.error('Failed to create chat session:', error)
          toast.error(getApiErrorMessage(error.response?.data?.detail || error.message, (key) => t(key), 'apiErrors.failedToCreateSession'))
          return false
        }
      }

      // Add user message optimistically
      userMessage = {
        id: `temp-${Date.now()}`,
        type: 'human',
        content: message,
        timestamp: new Date().toISOString()
      }
      const optimistic = userMessage
      setMessages(prev => [...prev, optimistic])

      const response = await sourceChatApi.sendMessage(sourceId, sessionId, {
        message,
        model_override: modelOverride
      }, controller.signal)

      if (!response) {
        throw new Error('No response body')
      }

      const reader = response.getReader()
      const decoder = new TextDecoder()
      let aiMessage: SourceChatMessage | null = null
      let buffer = ''

      while (true) {
        const { done, value } = await reader.read()
        if (done) break

        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')

        // Keep the last incomplete line in buffer
        buffer = lines.pop() || ''

        for (const line of lines) {
          if (line.startsWith('data: ')) {
            try {
              const jsonStr = line.slice(6).trim()
              if (!jsonStr) continue

              const data = JSON.parse(jsonStr)
              
              if (data.type === 'user_message') {
                // Sent right before the turn starts, and the question is saved in
                // its first step, so an abort after this point leaves the turn
                // accepted. The server keeps running the turn and saves the full
                // answer even after an abort.
                accepted = true
              } else if (data.type === 'ai_message') {
                aiStarted = true
                // Create AI message on first content chunk to avoid empty bubble
                if (!aiMessage) {
                  aiMessage = {
                    id: `ai-${Date.now()}`,
                    type: 'ai',
                    content: data.content || '',
                    timestamp: new Date().toISOString()
                  }
                  setMessages(prev => [...prev, aiMessage!])
                } else {
                  aiMessage.content += data.content || ''
                  setMessages(prev =>
                    prev.map(msg => msg.id === aiMessage!.id
                      ? { ...msg, content: aiMessage!.content }
                      : msg
                    )
                  )
                }
              } else if (data.type === 'context_indicators') {
                setContextIndicators(data.data)
              } else if (data.type === 'error') {
                throw new Error(data.message || 'Stream error')
              }
            } catch (e) {
              if (e instanceof SyntaxError) {
                console.error('Error parsing SSE data:', e)
              } else {
                throw e
              }
            }
          }
        }
      }
      return true
    } catch (err: unknown) {
      const error = err as { response?: { data?: { detail?: string } }, message?: string, name?: string };
      if (controller.signal.aborted) {
        // User stopped the answer. Not an error, so no toast.
        if (!accepted) {
          // The acknowledgement may have been in flight when Stop landed; the
          // server may already hold the question.
          if (sessionId) {
            const reconciled = await reconciledAbort(sessionId, baseline, message)
            if (reconciled) {
              queryClient.setQueryData(['sourceChatSession', sourceId, sessionId], reconciled)
              setMessages(reconciled.messages)
              return true
            }
          }
          // Stopped before the server stored the question: drop the optimistic
          // copy so the composer gets the typed text back.
          if (userMessage) {
            const droppedId = userMessage.id
            setMessages(prev => prev.filter(msg => msg.id !== droppedId))
          }
          return false
        }
        // The turn is accepted: keep the question and let the server finish the
        // stopped turn before reading the thread back.
        return true
      }
      if (error.name === 'AbortError') {
        return false
      }
      console.error('Error sending message:', error)
      toast.error(getApiErrorMessage(error.response?.data?.detail || error.message, (key) => t(key), 'apiErrors.failedToSendMessage'))
      // Remove optimistic messages on error
      setMessages(prev => prev.filter(msg => !msg.id.startsWith('temp-')))
      return false
    } finally {
      const stopped = controller.signal.aborted
      if (stopped && sessionId && accepted) {
        // Stop: the server finishes the turn in the background. Wait for it to
        // be written before resyncing, and keep the composer locked meanwhile.
        const settled = await waitForSettlement(
          sessionId,
          baseline + (aiStarted ? 2 : 1)
        )
        if (settled) {
          queryClient.setQueryData(['sourceChatSession', sourceId, sessionId], settled)
          setMessages(settled.messages)
        }
      }
      // Only the send that owns the controller clears the streaming state.
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null
        streamingRef.current = false
        setIsStreaming(false)
      }
      // Refetch session to get persisted messages (none exists if creating it failed)
      if (sessionId) refetchCurrentSession()
    }
  }, [sourceId, currentSessionId, messages.length, pendingModelOverride, refetchCurrentSession, waitForSettlement, reconciledAbort, queryClient, t])

  // Stop the in-flight answer. The send's own cleanup clears `isStreaming` once
  // the stopped turn has settled on the server.
  const cancelStreaming = useCallback(() => {
    abortControllerRef.current?.abort()
  }, [])

  // Abort any in-flight stream when leaving the page
  useEffect(() => {
    return () => abortControllerRef.current?.abort()
  }, [])

  // Switch session
  const switchSession = useCallback((sessionId: string) => {
    newChatRef.current = false
    // A pending choice belongs to the empty chat that never started; drop it
    // when the user opens an existing session instead of sending.
    setPendingModelOverride(null)
    setCurrentSessionId(sessionId)
    setContextIndicators(null)
  }, [])

  // Start a new chat: clear the thread without creating a session. The first
  // message creates it through the same auto-create path an untouched chat uses.
  const startNewChat = useCallback(() => {
    newChatRef.current = true
    newChatGenerationRef.current += 1
    setCurrentSessionId(null)
    setMessages([])
    setContextIndicators(null)
  }, [])

  // Set model override - updates the session when there is one, otherwise
  // keeps it for the message that creates the session.
  const setModelOverride = useCallback((model: string | null) => {
    if (currentSessionId) {
      updateSessionMutation.mutate({
        sessionId: currentSessionId,
        data: { model_override: model ?? undefined }
      })
    } else {
      setPendingModelOverride(model)
    }
  }, [currentSessionId, updateSessionMutation])

  // Create session
  const createSession = useCallback((data: Omit<CreateSourceChatSessionRequest, 'source_id'>) => {
    return createSessionMutation.mutate({
      ...data,
      // Include a pending model picked in an empty chat, like the first-message
      // path does (#1753).
      model_override: data.model_override ?? pendingModelOverride ?? undefined
    })
  }, [createSessionMutation, pendingModelOverride])

  // Update session
  const updateSession = useCallback((sessionId: string, data: UpdateSourceChatSessionRequest) => {
    return updateSessionMutation.mutate({ sessionId, data })
  }, [updateSessionMutation])

  // Delete session
  const deleteSession = useCallback((sessionId: string) => {
    return deleteSessionMutation.mutate(sessionId)
  }, [deleteSessionMutation])

  return {
    // State
    sessions,
    currentSession: sessions.find(s => s.id === currentSessionId),
    currentSessionId,
    messages,
    isStreaming,
    contextIndicators,
    loadingSessions,
    pendingModelOverride,
    
    // Actions
    createSession,
    updateSession,
    deleteSession,
    switchSession,
    startNewChat,
    sendMessage,
    cancelStreaming,
    setModelOverride,
    refetchSessions
  }
}
