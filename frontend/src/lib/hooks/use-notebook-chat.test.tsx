import { ReactNode } from 'react'
import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { toast } from 'sonner'
import { useNotebookChat } from './use-notebook-chat'
import { chatApi, ChatStreamError } from '@/lib/api/chat'

vi.mock('@/lib/api/chat', () => ({
  chatApi: {
    listSessions: vi.fn(),
    getSession: vi.fn(),
    createSession: vi.fn(),
    deleteSession: vi.fn(),
    buildContext: vi.fn(),
    sendMessageStream: vi.fn(),
  },
  ChatStreamError: class ChatStreamError extends Error {
    status: number
    code?: string
    suffixCode?: string

    constructor(status = 0, detail = '', code?: string, suffixCode?: string) {
      super(detail)
      this.status = status
      this.code = code
      this.suffixCode = suffixCode
    }
  },
}))

vi.mock('@/lib/hooks/use-translation', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}))

function wrapper({ children }: { children: ReactNode }) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
}

/** SSE body that already holds `events` and is closed. */
function sseStream(events: Array<Record<string, unknown>>) {
  const text = events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('')
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text))
      controller.close()
    },
  })
}

/** SSE body the test pushes events into. */
function openStream() {
  let controller!: ReadableStreamDefaultController<Uint8Array>
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c
    },
  })
  return {
    stream,
    send: (event: Record<string, unknown>) =>
      controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`)),
    close: () => controller.close(),
    fail: (error: Error) => controller.error(error),
  }
}

// Defined once so the hook's buildContext callback keeps a stable identity
const params = {
  notebookId: 'notebook:1',
  sources: [],
  notes: [],
  contextSelections: { sources: {}, notes: {} },
}

const session = {
  id: 'chat_session:1',
  title: 'hello',
  notebook_id: 'notebook:1',
  created: '2026-01-01T00:00:00',
  updated: '2026-01-01T00:00:00',
}

describe('useNotebookChat', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(chatApi.buildContext).mockResolvedValue({
      context: { sources: [], notes: [] },
      token_count: 0,
      char_count: 0,
    })
  })

  // A failed send used to resolve like a successful one, so the composer had
  // no way to give the typed text back (#1391).
  it('resolves to false when sending fails', async () => {
    vi.mocked(chatApi.listSessions).mockResolvedValue([session])
    vi.mocked(chatApi.getSession).mockResolvedValue({ ...session, messages: [] })
    vi.mocked(chatApi.sendMessageStream).mockRejectedValue(new Error('Network Error'))

    const { result } = renderHook(() => useNotebookChat(params), { wrapper })
    await waitFor(() => expect(result.current.currentSessionId).toBe(session.id))

    let sent: boolean | undefined
    await act(async () => {
      sent = await result.current.sendMessage('hello')
    })

    expect(sent).toBe(false)
    expect(toast.error).toHaveBeenCalled()
    expect(result.current.messages).toEqual([])
  })

  // The chat must count as sending while its session is still being created,
  // so the composer and session switcher stay disabled for the whole send (#1597).
  it('marks the chat as sending while a new session is being created', async () => {
    vi.mocked(chatApi.listSessions).mockResolvedValue([])
    let createResolve!: (value: Awaited<ReturnType<typeof chatApi.createSession>>) => void
    vi.mocked(chatApi.createSession).mockReturnValue(new Promise(resolve => { createResolve = resolve }))
    vi.mocked(chatApi.getSession).mockResolvedValue({ ...session, messages: [] })
    vi.mocked(chatApi.sendMessageStream).mockResolvedValue(sseStream([]))

    const { result } = renderHook(() => useNotebookChat(params), { wrapper })
    await waitFor(() => expect(chatApi.listSessions).toHaveBeenCalled())

    let sending!: Promise<boolean>
    act(() => {
      sending = result.current.sendMessage('hello')
    })

    await waitFor(() => expect(chatApi.createSession).toHaveBeenCalled())
    expect(result.current.isSending).toBe(true)

    await act(async () => {
      createResolve(session)
      await sending
    })

    expect(result.current.isSending).toBe(false)
  })

  it('shows loaded session history after a send fails', async () => {
    vi.mocked(chatApi.listSessions).mockResolvedValue([])
    let createResolve!: (value: Awaited<ReturnType<typeof chatApi.createSession>>) => void
    vi.mocked(chatApi.createSession).mockReturnValue(new Promise(resolve => { createResolve = resolve }))
    let historyResolve!: (value: Awaited<ReturnType<typeof chatApi.getSession>>) => void
    vi.mocked(chatApi.getSession).mockReturnValue(new Promise(resolve => { historyResolve = resolve }))
    let sendReject!: (reason: Error) => void
    vi.mocked(chatApi.sendMessageStream).mockReturnValue(new Promise((_, reject) => { sendReject = reject }))

    const { result } = renderHook(() => useNotebookChat(params), { wrapper })
    await waitFor(() => expect(chatApi.listSessions).toHaveBeenCalled())

    let sending!: Promise<boolean>
    act(() => {
      sending = result.current.sendMessage('new question')
    })

    await waitFor(() => expect(chatApi.createSession).toHaveBeenCalled())
    await act(async () => {
      createResolve(session)
    })
    await waitFor(() => expect(chatApi.getSession).toHaveBeenCalled())

    const history = [{ id: 'old-message', type: 'human' as const, content: 'previous question' }]
    await act(async () => {
      historyResolve({ ...session, messages: history })
      await waitFor(() => expect(result.current.currentSession).toHaveProperty('messages', history))
    })
    expect(result.current.messages.map(message => message.content)).toEqual(['new question'])

    await act(async () => {
      sendReject(new Error('Network Error'))
      expect(await sending).toBe(false)
    })

    expect(result.current.messages).toEqual(history)
  })

  it('keeps streamed content when the final refetch fails', async () => {
    vi.mocked(chatApi.listSessions).mockResolvedValue([session])
    vi.mocked(chatApi.getSession)
      .mockResolvedValueOnce({ ...session, messages: [] })
      .mockRejectedValueOnce(new Error('Refetch failed'))
    vi.mocked(chatApi.sendMessageStream).mockResolvedValue(
      sseStream([{ type: 'token', content: 'hi there' }, { type: 'complete', content: 'hi there' }])
    )

    const { result } = renderHook(() => useNotebookChat(params), { wrapper })
    await waitFor(() => expect(result.current.currentSessionId).toBe(session.id))
    await waitFor(() => expect(chatApi.getSession).toHaveBeenCalledTimes(1))

    await act(async () => {
      expect(await result.current.sendMessage('hello')).toBe(true)
    })

    expect(result.current.messages.map(message => message.content)).toEqual(['hello', 'hi there'])
    // The final refetch ran and failed; the streamed content survived it.
    expect(chatApi.getSession).toHaveBeenCalledTimes(2)
  })

  // Creating the session enables the session query, which comes back with no
  // messages while the reply is still being generated. That used to replace
  // the list and hide the question until the answer arrived (#1391).
  it('keeps the first message of a new chat visible while the reply is pending', async () => {
    vi.mocked(chatApi.listSessions).mockResolvedValue([])
    vi.mocked(chatApi.createSession).mockResolvedValue(session)
    let serverMessages: Array<{ id: string, type: 'human' | 'ai', content: string }> = []
    vi.mocked(chatApi.getSession).mockImplementation(
      async () => ({ ...session, messages: serverMessages })
    )
    const stream = openStream()
    vi.mocked(chatApi.sendMessageStream).mockResolvedValue(stream.stream)

    const { result } = renderHook(() => useNotebookChat(params), { wrapper })
    await waitFor(() => expect(chatApi.listSessions).toHaveBeenCalled())

    let sending!: Promise<boolean>
    act(() => {
      sending = result.current.sendMessage('hello')
    })

    // Wait until the empty session has loaded, then let its effects run
    await waitFor(() => expect(result.current.currentSession).toHaveProperty('messages'))
    await act(async () => {})

    expect(result.current.messages.map(m => m.content)).toEqual(['hello'])

    serverMessages = [
      { id: 'm1', type: 'human', content: 'hello' },
      { id: 'm2', type: 'ai', content: 'hi there' },
    ]
    let sent: boolean | undefined
    await act(async () => {
      stream.send({ type: 'token', content: 'hi ' })
      stream.send({ type: 'complete', content: 'hi there' })
      stream.close()
      sent = await sending
    })

    expect(sent).toBe(true)
    expect(result.current.messages.map(m => m.content)).toEqual(['hello', 'hi there'])
  })

  // A stopped turn keeps its partial answer: the composer must treat it as a
  // successful send (draft stays cleared) and the bubble must survive.
  it('keeps the partial answer when the turn is stopped', async () => {
    vi.mocked(chatApi.listSessions).mockResolvedValue([session])
    vi.mocked(chatApi.getSession).mockResolvedValue({ ...session, messages: [] })
    const stream = openStream()
    vi.mocked(chatApi.sendMessageStream).mockImplementation(
      (_data, signal) => new Promise((resolve, reject) => {
        signal?.addEventListener('abort', () => {
          stream.fail(new DOMException('Aborted', 'AbortError'))
          reject(new DOMException('Aborted', 'AbortError'))
        })
        resolve(stream.stream)
      })
    )

    const { result } = renderHook(() => useNotebookChat(params), { wrapper })
    await waitFor(() => expect(result.current.currentSessionId).toBe(session.id))

    let sending!: Promise<boolean>
    await act(async () => {
      sending = result.current.sendMessage('hello')
      stream.send({ type: 'user_message', content: 'hello' })
      stream.send({ type: 'token', content: 'part' })
    })
    await waitFor(() => expect(result.current.messages.map(m => m.content)).toEqual(['hello', 'part']))

    vi.mocked(chatApi.getSession).mockResolvedValue({
      ...session,
      messages: [
        { id: 'm1', type: 'human' as const, content: 'hello' },
        { id: 'm2', type: 'ai' as const, content: 'part' },
      ],
    })

    await act(async () => {
      result.current.stopStreaming()
      expect(await sending).toBe(true)
    })

    expect(result.current.messages.map(m => m.content)).toEqual(['hello', 'part'])
  })

  // Stopping before the request reaches the server must give the question
  // back: the server never saw it, so its thread is not authoritative.
  it('returns false and drops the question when stopped before the request is sent', async () => {
    vi.mocked(chatApi.listSessions).mockResolvedValue([session])
    vi.mocked(chatApi.getSession).mockResolvedValue({ ...session, messages: [] })
    vi.mocked(chatApi.sendMessageStream).mockImplementation(
      (_data, signal) => new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'))
        })
      })
    )

    const { result } = renderHook(() => useNotebookChat(params), { wrapper })
    await waitFor(() => expect(result.current.currentSessionId).toBe(session.id))

    let sending!: Promise<boolean>
    await act(async () => {
      sending = result.current.sendMessage('hello')
    })
    await waitFor(() => expect(chatApi.sendMessageStream).toHaveBeenCalled())
    expect(result.current.messages.map(m => m.content)).toEqual(['hello'])

    let sent: boolean | undefined
    await act(async () => {
      result.current.stopStreaming()
      sent = await sending
    })

    expect(sent).toBe(false)
    expect(result.current.messages).toEqual([])
  })

  // Stop after the server acknowledged the question but before any token: the
  // question is in the thread, so the turn is a success with no answer yet.
  it('keeps an acknowledged question when stopped during prefill', async () => {
    vi.mocked(chatApi.listSessions).mockResolvedValue([session])
    vi.mocked(chatApi.getSession).mockResolvedValue({ ...session, messages: [] })
    const stream = openStream()
    vi.mocked(chatApi.sendMessageStream).mockImplementation(
      (_data, signal) => new Promise((resolve, reject) => {
        signal?.addEventListener('abort', () => {
          stream.fail(new DOMException('Aborted', 'AbortError'))
          reject(new DOMException('Aborted', 'AbortError'))
        })
        resolve(stream.stream)
      })
    )

    const { result } = renderHook(() => useNotebookChat(params), { wrapper })
    await waitFor(() => expect(result.current.currentSessionId).toBe(session.id))

    let sending!: Promise<boolean>
    await act(async () => {
      sending = result.current.sendMessage('hello')
      stream.send({ type: 'user_message', content: 'hello' })
    })
    await waitFor(() => expect(chatApi.sendMessageStream).toHaveBeenCalled())

    vi.mocked(chatApi.getSession).mockResolvedValue({
      ...session,
      messages: [{ id: 'm1', type: 'human' as const, content: 'hello' }],
    })

    let sent: boolean | undefined
    await act(async () => {
      result.current.stopStreaming()
      sent = await sending
    })

    expect(sent).toBe(true)
    expect(result.current.messages.map(m => m.content)).toEqual(['hello'])
  })

  // The ack can be in flight when the stop lands: if the server stored the
  // question anyway, the turn is accepted and must not be retried blindly.
  it('accepts a stopped turn whose question the server did store', async () => {
    vi.mocked(chatApi.listSessions).mockResolvedValue([session])
    vi.mocked(chatApi.getSession).mockResolvedValue({ ...session, messages: [] })
    const stream = openStream()
    vi.mocked(chatApi.sendMessageStream).mockImplementation(
      (_data, signal) => new Promise((resolve, reject) => {
        signal?.addEventListener('abort', () => {
          stream.fail(new DOMException('Aborted', 'AbortError'))
          reject(new DOMException('Aborted', 'AbortError'))
        })
        resolve(stream.stream)
      })
    )

    const { result } = renderHook(() => useNotebookChat(params), { wrapper })
    await waitFor(() => expect(result.current.currentSessionId).toBe(session.id))

    let sending!: Promise<boolean>
    await act(async () => {
      sending = result.current.sendMessage('hello')
    })
    await waitFor(() => expect(chatApi.sendMessageStream).toHaveBeenCalled())

    // Stored server-side, but the ack event never made it to the client.
    vi.mocked(chatApi.getSession).mockResolvedValue({
      ...session,
      messages: [{ id: 'm1', type: 'human' as const, content: 'hello' }],
    })

    let sent: boolean | undefined
    await act(async () => {
      result.current.stopStreaming()
      sent = await sending
    })

    expect(sent).toBe(true)
    expect(result.current.messages.map(m => m.content)).toEqual(['hello'])
  })

  // Endpoint-authored suffix text is translated and appended to the reason.
  it('appends the translated suffix to a streamed error', async () => {
    vi.mocked(chatApi.listSessions).mockResolvedValue([session])
    vi.mocked(chatApi.getSession).mockResolvedValue({ ...session, messages: [] })
    vi.mocked(chatApi.sendMessageStream).mockResolvedValue(
      sseStream([
        { type: 'token', content: 'part' },
        { type: 'error', message: 'provider exploded', suffix_code: 'partial_lost' },
      ])
    )

    const { result } = renderHook(() => useNotebookChat(params), { wrapper })
    await waitFor(() => expect(result.current.currentSessionId).toBe(session.id))

    await act(async () => {
      expect(await result.current.sendMessage('hello')).toBe(false)
    })

    expect(toast.error).toHaveBeenCalledWith(
      'provider exploded chat.errors.partial_lost'
    )
  })

  // The axios interceptor clears auth for every other API call; the fetch-based
  // stream has to do its own.
  it('clears auth state and redirects on a 401 from the stream', async () => {
    vi.mocked(chatApi.listSessions).mockResolvedValue([session])
    vi.mocked(chatApi.getSession).mockResolvedValue({ ...session, messages: [] })
    vi.mocked(chatApi.sendMessageStream).mockRejectedValue(new ChatStreamError(401))

    const originalLocation = window.location
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...originalLocation, href: '' },
    })
    localStorage.setItem('auth-storage', 'x')

    const { result } = renderHook(() => useNotebookChat(params), { wrapper })
    await waitFor(() => expect(result.current.currentSessionId).toBe(session.id))

    await act(async () => {
      expect(await result.current.sendMessage('hello')).toBe(false)
    })

    expect(localStorage.getItem('auth-storage')).toBeNull()
    expect(window.location.href).toBe('/login')

    Object.defineProperty(window, 'location', {
      configurable: true,
      value: originalLocation,
    })
  })

  // New chat clears to an empty thread; the auto-select effect must not pull the
  // latest session back in underneath it (#1713).
  it('keeps a new chat empty instead of selecting the latest session', async () => {
    vi.mocked(chatApi.listSessions).mockResolvedValue([session])
    vi.mocked(chatApi.getSession).mockResolvedValue({
      ...session,
      messages: [{ id: 'm1', type: 'human', content: 'previous question' }],
    })

    const { result } = renderHook(() => useNotebookChat(params), { wrapper })
    await waitFor(() => expect(result.current.currentSessionId).toBe(session.id))
    await waitFor(() => expect(result.current.messages).toHaveLength(1))

    act(() => result.current.startNewChat())

    expect(result.current.currentSessionId).toBeNull()
    expect(result.current.messages).toEqual([])

    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    expect(result.current.currentSessionId).toBeNull()
  })

  // The empty chat behaves like one that never had a session: the first message
  // creates it and titles it from the message (#1713).
  it('creates the session from the first message after a new chat', async () => {
    const created = { ...session, id: 'chat_session:2', title: 'hello' }
    vi.mocked(chatApi.listSessions).mockResolvedValue([session])
    vi.mocked(chatApi.getSession).mockResolvedValue({ ...session, messages: [] })
    vi.mocked(chatApi.createSession).mockResolvedValue(created)
    vi.mocked(chatApi.sendMessageStream).mockResolvedValue(
      sseStream([{ type: 'token', content: 'hi' }, { type: 'complete', content: 'hi' }])
    )

    const { result } = renderHook(() => useNotebookChat(params), { wrapper })
    await waitFor(() => expect(result.current.currentSessionId).toBe(session.id))

    act(() => result.current.startNewChat())
    await act(async () => {
      expect(await result.current.sendMessage('hello')).toBe(true)
    })

    expect(chatApi.createSession).toHaveBeenCalledWith(
      expect.objectContaining({ notebook_id: 'notebook:1', title: 'hello' })
    )
    expect(chatApi.sendMessageStream).toHaveBeenCalledWith(
      expect.objectContaining({ session_id: 'chat_session:2' }),
      expect.anything()
    )
    expect(result.current.currentSessionId).toBe('chat_session:2')
  })

  // A create started from the Sessions dialog can resolve after the user has
  // already pressed New chat; the late result must not reopen the thread.
  it('ignores a session create that resolves after a new chat', async () => {
    const created = { ...session, id: 'chat_session:late', title: 'typed' }
    vi.mocked(chatApi.listSessions).mockResolvedValue([session])
    vi.mocked(chatApi.getSession).mockResolvedValue({ ...session, messages: [] })
    let resolveCreate!: (value: typeof created) => void
    vi.mocked(chatApi.createSession).mockReturnValue(
      new Promise(resolve => { resolveCreate = resolve })
    )

    const { result } = renderHook(() => useNotebookChat(params), { wrapper })
    await waitFor(() => expect(result.current.currentSessionId).toBe(session.id))

    act(() => { result.current.createSession('typed') })
    act(() => result.current.startNewChat())

    await act(async () => {
      resolveCreate(created)
      await new Promise(resolve => setTimeout(resolve, 0))
    })

    expect(chatApi.createSession).toHaveBeenCalled()
    expect(result.current.currentSessionId).toBeNull()
    expect(result.current.messages).toEqual([])
  })

  // The cached list still held the deleted session until it was refetched, so
  // the auto-select effect opened that session again.
  it('opens the next session when the open one is deleted', async () => {
    const older = { ...session, id: 'chat_session:0', title: 'older' }
    let resolveList!: (value: typeof session[]) => void
    vi.mocked(chatApi.listSessions)
      .mockResolvedValueOnce([session, older])
      .mockReturnValue(new Promise(resolve => { resolveList = resolve }))
    vi.mocked(chatApi.getSession).mockImplementation(async id => ({
      ...(id === older.id ? older : session),
      messages: [{ id: 'm1', type: 'human', content: `question in ${id}` }],
    }))
    vi.mocked(chatApi.deleteSession).mockResolvedValue()

    const { result } = renderHook(() => useNotebookChat(params), { wrapper })
    await waitFor(() => expect(result.current.messages[0]?.content).toBe(`question in ${session.id}`))

    act(() => result.current.deleteSession(session.id))
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('chat.sessionDeleted'))
    await act(async () => { resolveList([older]) })
    await waitFor(() => expect(result.current.sessions).toEqual([older]))

    expect(result.current.currentSessionId).toBe(older.id)
    await waitFor(() => expect(result.current.messages[0]?.content).toBe(`question in ${older.id}`))
  })

  it('leaves an empty chat when the only session is deleted and the list cannot be refetched', async () => {
    vi.mocked(chatApi.listSessions)
      .mockResolvedValueOnce([session])
      .mockRejectedValue(new Error('Network Error'))
    vi.mocked(chatApi.getSession).mockResolvedValue({
      ...session,
      messages: [{ id: 'm1', type: 'human', content: 'hello' }],
    })
    vi.mocked(chatApi.deleteSession).mockResolvedValue()

    const { result } = renderHook(() => useNotebookChat(params), { wrapper })
    await waitFor(() => expect(result.current.messages).toHaveLength(1))

    act(() => result.current.deleteSession(session.id))
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('chat.sessionDeleted'))
    await waitFor(() => expect(chatApi.listSessions).toHaveBeenCalledTimes(2))

    expect(result.current.currentSessionId).toBeNull()
    expect(result.current.messages).toEqual([])
  })

  // A model picked in an empty chat must not carry over to a session opened
  // instead of sending the first message (#1753).
  it('drops the pending model when switching to an existing session', async () => {
    vi.mocked(chatApi.listSessions).mockResolvedValue([session])
    vi.mocked(chatApi.getSession).mockResolvedValue({ ...session, messages: [] })

    const { result } = renderHook(() => useNotebookChat(params), { wrapper })
    await waitFor(() => expect(result.current.currentSessionId).toBe(session.id))

    act(() => result.current.startNewChat())
    act(() => result.current.setModelOverride('gpt-4o'))
    expect(result.current.pendingModelOverride).toBe('gpt-4o')

    act(() => result.current.switchSession(session.id))

    expect(result.current.currentSessionId).toBe(session.id)
    expect(result.current.pendingModelOverride).toBeNull()
  })

  // Creating a session from the sessions dialog while a model is pending must
  // apply that choice to the new session and clear the pending state (#1753).
  it('applies the pending model when creating a session from the dialog', async () => {
    const created = { ...session, id: 'chat_session:2', title: 'typed', model_override: 'gpt-4o' }
    vi.mocked(chatApi.listSessions).mockResolvedValue([session])
    vi.mocked(chatApi.getSession).mockResolvedValue({ ...session, messages: [] })
    vi.mocked(chatApi.createSession).mockResolvedValue(created)

    const { result } = renderHook(() => useNotebookChat(params), { wrapper })
    await waitFor(() => expect(result.current.currentSessionId).toBe(session.id))

    act(() => result.current.startNewChat())
    act(() => result.current.setModelOverride('gpt-4o'))
    expect(result.current.pendingModelOverride).toBe('gpt-4o')

    act(() => result.current.createSession('typed'))

    await waitFor(() => expect(result.current.currentSessionId).toBe(created.id))
    expect(chatApi.createSession).toHaveBeenCalledWith(
      expect.objectContaining({ notebook_id: 'notebook:1', title: 'typed', model_override: 'gpt-4o' })
    )
    expect(result.current.pendingModelOverride).toBeNull()
  })
})
