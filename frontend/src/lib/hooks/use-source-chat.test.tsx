import { ReactNode } from 'react'
import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { useSourceChat } from './use-source-chat'
import { sourceChatApi } from '@/lib/api/source-chat'
import { toast } from 'sonner'

vi.mock('@/lib/api/source-chat', () => ({
  sourceChatApi: {
    listSessions: vi.fn(),
    getSession: vi.fn(),
    createSession: vi.fn(),
    deleteSession: vi.fn(),
    sendMessage: vi.fn(),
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

const session = {
  id: 'chat_session:abc',
  title: 'Session',
  source_id: 'source:xyz',
  created: '2026-01-01T00:00:00',
  updated: '2026-01-01T00:00:00',
}

describe('useSourceChat', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  // The context badge used to come only from the SSE event, so it disappeared
  // after a refresh even though GET session returns it (#1393).
  it('restores context indicators from the loaded session', async () => {
    const indicators = { sources: ['source:xyz'], insights: [], notes: [] }
    vi.mocked(sourceChatApi.listSessions).mockResolvedValue([
      {
        id: 'chat_session:abc',
        title: 'Session',
        source_id: 'source:xyz',
        created: '2026-01-01T00:00:00',
        updated: '2026-01-01T00:00:00',
      },
    ])
    vi.mocked(sourceChatApi.getSession).mockResolvedValue({
      id: 'chat_session:abc',
      title: 'Session',
      source_id: 'source:xyz',
      created: '2026-01-01T00:00:00',
      updated: '2026-01-01T00:00:00',
      messages: [{ id: 'm1', type: 'human', content: 'hello' }],
      context_indicators: indicators,
    })

    const { result } = renderHook(() => useSourceChat('source:xyz'), { wrapper })

    await waitFor(() => expect(result.current.contextIndicators).toEqual(indicators))
    expect(result.current.messages).toHaveLength(1)
  })

  // A failed send used to resolve like a successful one, so the composer had
  // no way to give the typed text back (#1391).
  it('resolves to false when sending fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(sourceChatApi.listSessions).mockResolvedValue([session])
    vi.mocked(sourceChatApi.getSession).mockResolvedValue({ ...session, messages: [] })
    vi.mocked(sourceChatApi.sendMessage).mockRejectedValue(new TypeError('Failed to fetch'))

    const { result } = renderHook(() => useSourceChat('source:xyz'), { wrapper })
    await waitFor(() => expect(result.current.currentSessionId).toBe(session.id))

    let sent: boolean | undefined
    await act(async () => {
      sent = await result.current.sendMessage('hello')
    })

    expect(sent).toBe(false)
    expect(result.current.messages).toEqual([])
  })

  // Creating the session enables the session query, which comes back with no
  // messages while the answer is still streaming. That used to replace the
  // list and hide the question (#1391).
  it('keeps the first message of a new chat visible while the answer streams', async () => {
    const indicators = { sources: ['source:xyz'], insights: [], notes: [] }
    vi.mocked(sourceChatApi.listSessions).mockResolvedValue([])
    vi.mocked(sourceChatApi.createSession).mockResolvedValue(session)
    vi.mocked(sourceChatApi.getSession).mockResolvedValue({
      ...session,
      messages: [],
      context_indicators: indicators,
    })
    let stream!: ReadableStreamDefaultController
    vi.mocked(sourceChatApi.sendMessage).mockResolvedValue(
      new ReadableStream({ start(controller) { stream = controller } })
    )

    const { result } = renderHook(() => useSourceChat('source:xyz'), { wrapper })
    await waitFor(() => expect(sourceChatApi.listSessions).toHaveBeenCalled())

    let sending!: Promise<boolean>
    act(() => {
      sending = result.current.sendMessage('hello')
    })

    // The badge shows once the empty session has loaded and its effect has run
    await waitFor(() => expect(result.current.contextIndicators).toEqual(indicators))

    expect(result.current.messages.map(m => m.content)).toEqual(['hello'])

    const messages = [
      { id: 'm1', type: 'human' as const, content: 'hello' },
      { id: 'm2', type: 'ai' as const, content: 'hi there' },
    ]
    vi.mocked(sourceChatApi.getSession).mockResolvedValue({ ...session, messages })
    let sent: boolean | undefined
    await act(async () => {
      stream.enqueue(new TextEncoder().encode('data: {"type":"ai_message","content":"hi there"}\n\n'))
      stream.close()
      sent = await sending
    })

    expect(sent).toBe(true)
    await waitFor(() =>
      expect(result.current.messages.map(m => m.content)).toEqual(['hello', 'hi there'])
    )
  })

  // The backend sends ": ping" SSE comments while the model generates. The
  // parser must skip them and still render the reply (#1327).
  it('skips SSE keepalive comments and renders the reply', async () => {
    vi.mocked(sourceChatApi.listSessions).mockResolvedValue([session])
    vi.mocked(sourceChatApi.getSession).mockResolvedValue({ ...session, messages: [] })
    const encoder = new TextEncoder()
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(': ping\n\n'))
        controller.enqueue(encoder.encode(': ping\n\n'))
        controller.enqueue(encoder.encode('data: {"type":"ai_message","content":"hi there"}\n\n'))
        controller.close()
      },
    })
    vi.mocked(sourceChatApi.sendMessage).mockResolvedValue(stream)

    const { result } = renderHook(() => useSourceChat('source:xyz'), { wrapper })
    await waitFor(() => expect(result.current.currentSessionId).toBe(session.id))

    let sent: boolean | undefined
    await act(async () => {
      sent = await result.current.sendMessage('hello')
    })

    expect(sent).toBe(true)
    expect(result.current.messages.map(m => m.content)).toEqual(['hello', 'hi there'])
  })

  // The chat must count as streaming while its session is still being created,
  // so the composer and session switcher stay disabled for the whole send (#1597).
  it('marks the chat as streaming while a new session is being created', async () => {
    vi.mocked(sourceChatApi.listSessions).mockResolvedValue([])
    let createResolve!: (value: Awaited<ReturnType<typeof sourceChatApi.createSession>>) => void
    vi.mocked(sourceChatApi.createSession).mockReturnValue(new Promise(resolve => { createResolve = resolve }))
    vi.mocked(sourceChatApi.getSession).mockResolvedValue({ ...session, messages: [] })
    const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.close() } })
    vi.mocked(sourceChatApi.sendMessage).mockResolvedValue(stream)

    const { result } = renderHook(() => useSourceChat('source:xyz'), { wrapper })
    await waitFor(() => expect(sourceChatApi.listSessions).toHaveBeenCalled())

    let sending!: Promise<boolean>
    act(() => {
      sending = result.current.sendMessage('hello')
    })

    await waitFor(() => expect(sourceChatApi.createSession).toHaveBeenCalled())
    expect(result.current.isStreaming).toBe(true)

    await act(async () => {
      createResolve(session)
      await sending
    })

    expect(result.current.isStreaming).toBe(false)
  })

  // New chat clears the thread and keeps it empty until the first message
  // creates a session, even though older sessions exist (#1713).
  it('keeps a new chat empty instead of selecting the latest session', async () => {
    vi.mocked(sourceChatApi.listSessions).mockResolvedValue([session])
    vi.mocked(sourceChatApi.getSession).mockResolvedValue({
      ...session,
      messages: [{ id: 'm1', type: 'human', content: 'hello' }],
      context_indicators: { sources: ['source:xyz'], insights: [], notes: [] },
    })

    const { result } = renderHook(() => useSourceChat('source:xyz'), { wrapper })
    await waitFor(() => expect(result.current.currentSessionId).toBe(session.id))
    await waitFor(() => expect(result.current.messages).toHaveLength(1))

    act(() => result.current.startNewChat())

    expect(result.current.currentSessionId).toBeNull()
    expect(result.current.messages).toEqual([])
    expect(result.current.contextIndicators).toBeNull()

    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    expect(result.current.currentSessionId).toBeNull()
  })

  // A create started from the Sessions dialog can resolve after the user has
  // already pressed New chat; the late result must not reopen the thread.
  it('ignores a session create that resolves after a new chat', async () => {
    const created = { ...session, id: 'chat_session:late', title: 'typed' }
    vi.mocked(sourceChatApi.listSessions).mockResolvedValue([session])
    vi.mocked(sourceChatApi.getSession).mockResolvedValue({ ...session, messages: [] })
    let resolveCreate!: (value: typeof created) => void
    vi.mocked(sourceChatApi.createSession).mockReturnValue(
      new Promise(resolve => { resolveCreate = resolve })
    )

    const { result } = renderHook(() => useSourceChat('source:xyz'), { wrapper })
    await waitFor(() => expect(result.current.currentSessionId).toBe(session.id))

    act(() => { result.current.createSession({ title: 'typed' }) })
    act(() => result.current.startNewChat())

    await act(async () => {
      resolveCreate(created)
      await new Promise(resolve => setTimeout(resolve, 0))
    })

    expect(sourceChatApi.createSession).toHaveBeenCalled()
    expect(result.current.currentSessionId).toBeNull()
    expect(result.current.messages).toEqual([])
  })

  // Picking a model with no session used to do nothing, so the first message
  // created a session without it (#1713).
  it('creates the session with the model picked after a new chat', async () => {
    const created = { ...session, id: 'chat_session:2', title: 'hello', model_override: 'gpt-4o' }
    vi.mocked(sourceChatApi.listSessions).mockResolvedValue([session])
    vi.mocked(sourceChatApi.getSession).mockResolvedValue({ ...session, messages: [] })
    vi.mocked(sourceChatApi.createSession).mockResolvedValue(created)
    vi.mocked(sourceChatApi.sendMessage).mockResolvedValue(
      new ReadableStream<Uint8Array>({ start(controller) { controller.close() } })
    )

    const { result } = renderHook(() => useSourceChat('source:xyz'), { wrapper })
    await waitFor(() => expect(result.current.currentSessionId).toBe(session.id))

    act(() => result.current.startNewChat())
    act(() => result.current.setModelOverride('gpt-4o'))

    expect(result.current.pendingModelOverride).toBe('gpt-4o')

    await act(async () => {
      expect(await result.current.sendMessage('hello')).toBe(true)
    })

    expect(sourceChatApi.createSession).toHaveBeenCalledWith(
      'source:xyz',
      expect.objectContaining({ title: 'hello', model_override: 'gpt-4o' })
    )
    expect(result.current.pendingModelOverride).toBeNull()
  })

  // Stop after the server accepted the question: the send resolves true (the
  // question stays in the thread), the composer unlocks only after the stopped
  // turn is read back, and the question appears once.
  it('keeps an accepted question once when the stream is stopped', async () => {
    vi.mocked(sourceChatApi.listSessions).mockResolvedValue([session])
    vi.mocked(sourceChatApi.getSession).mockResolvedValue({ ...session, messages: [] })
    // Once the server has stored the question, the stopped turn reads back as persisted.
    const stored = {
      ...session,
      messages: [{ id: 'msg-1', type: 'human' as const, content: 'hello', timestamp: '2026-01-01T00:00:00' }],
    }
    vi.mocked(sourceChatApi.sendMessage).mockImplementation(async (_id, _sid, _body, signal) => {
      return new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: {"type":"user_message","content":"hello"}\n\n'))
          signal?.addEventListener('abort', () =>
            controller.error(Object.assign(new Error('aborted'), { name: 'AbortError' }))
          )
        },
      })
    })

    const { result } = renderHook(() => useSourceChat('source:xyz'), { wrapper })
    await waitFor(() => expect(result.current.currentSessionId).toBe(session.id))

    let sending!: Promise<boolean>
    act(() => {
      sending = result.current.sendMessage('hello')
    })
    await waitFor(() => expect(sourceChatApi.sendMessage).toHaveBeenCalled())

    vi.mocked(sourceChatApi.getSession).mockResolvedValue(stored)
    act(() => {
      result.current.cancelStreaming()
    })

    await act(async () => {
      expect(await sending).toBe(true)
    })

    expect(result.current.isStreaming).toBe(false)
    expect(result.current.messages.filter(m => m.content === 'hello')).toHaveLength(1)
  })

  // Stop before the server acknowledged the question and the thread does not
  // hold it: the send resolves false and the optimistic copy is removed, so the
  // composer gets the typed text back.
  it('resolves to false and drops the question when stopped before it is accepted', async () => {
    vi.mocked(sourceChatApi.listSessions).mockResolvedValue([session])
    vi.mocked(sourceChatApi.getSession).mockResolvedValue({ ...session, messages: [] })
    vi.mocked(sourceChatApi.sendMessage).mockImplementation(async (_id, _sid, _body, signal) => {
      return new ReadableStream<Uint8Array>({
        start(controller) {
          signal?.addEventListener('abort', () =>
            controller.error(Object.assign(new Error('aborted'), { name: 'AbortError' }))
          )
        },
      })
    })

    const { result } = renderHook(() => useSourceChat('source:xyz'), { wrapper })
    await waitFor(() => expect(result.current.currentSessionId).toBe(session.id))

    let sending!: Promise<boolean>
    act(() => {
      sending = result.current.sendMessage('hello')
    })
    await waitFor(() => expect(sourceChatApi.sendMessage).toHaveBeenCalled())
    await waitFor(() => expect(result.current.messages.map(m => m.content)).toEqual(['hello']))

    act(() => {
      result.current.cancelStreaming()
    })

    await act(async () => {
      expect(await sending).toBe(false)
    })

    expect(result.current.isStreaming).toBe(false)
    expect(result.current.messages).toEqual([])
    expect(toast.error).not.toHaveBeenCalled()
  })

  // The cached list still held the deleted session until it was refetched, so
  // the auto-select effect opened that session again.
  it('opens the next session when the open one is deleted', async () => {
    const older = { ...session, id: 'chat_session:older', title: 'older' }
    let resolveList!: (value: typeof session[]) => void
    vi.mocked(sourceChatApi.listSessions)
      .mockResolvedValueOnce([session, older])
      .mockReturnValue(new Promise(resolve => { resolveList = resolve }))
    vi.mocked(sourceChatApi.getSession).mockImplementation(async (_sourceId, id) => ({
      ...(id === older.id ? older : session),
      messages: [{ id: 'm1', type: 'human', content: `question in ${id}` }],
    }))
    vi.mocked(sourceChatApi.deleteSession).mockResolvedValue()

    const { result } = renderHook(() => useSourceChat('source:xyz'), { wrapper })
    await waitFor(() => expect(result.current.messages[0]?.content).toBe(`question in ${session.id}`))

    act(() => result.current.deleteSession(session.id))
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('chat.sessionDeleted'))
    await act(async () => { resolveList([older]) })
    await waitFor(() => expect(result.current.sessions).toEqual([older]))

    expect(result.current.currentSessionId).toBe(older.id)
    await waitFor(() => expect(result.current.messages[0]?.content).toBe(`question in ${older.id}`))
  })

  it('leaves an empty chat when the only session is deleted and the list cannot be refetched', async () => {
    vi.mocked(sourceChatApi.listSessions)
      .mockResolvedValueOnce([session])
      .mockRejectedValue(new Error('Network Error'))
    vi.mocked(sourceChatApi.getSession).mockResolvedValue({
      ...session,
      messages: [{ id: 'm1', type: 'human', content: 'hello' }],
    })
    vi.mocked(sourceChatApi.deleteSession).mockResolvedValue()

    const { result } = renderHook(() => useSourceChat('source:xyz'), { wrapper })
    await waitFor(() => expect(result.current.messages).toHaveLength(1))

    act(() => result.current.deleteSession(session.id))
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('chat.sessionDeleted'))
    await waitFor(() => expect(sourceChatApi.listSessions).toHaveBeenCalledTimes(2))

    expect(result.current.currentSessionId).toBeNull()
    expect(result.current.messages).toEqual([])
  })

  // A model picked in an empty chat must not carry over to a session opened
  // instead of sending the first message (#1753).
  it('drops the pending model when switching to an existing session', async () => {
    vi.mocked(sourceChatApi.listSessions).mockResolvedValue([session])
    vi.mocked(sourceChatApi.getSession).mockResolvedValue({ ...session, messages: [] })

    const { result } = renderHook(() => useSourceChat('source:xyz'), { wrapper })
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
    vi.mocked(sourceChatApi.listSessions).mockResolvedValue([session])
    vi.mocked(sourceChatApi.getSession).mockResolvedValue({ ...session, messages: [] })
    vi.mocked(sourceChatApi.createSession).mockResolvedValue(created)

    const { result } = renderHook(() => useSourceChat('source:xyz'), { wrapper })
    await waitFor(() => expect(result.current.currentSessionId).toBe(session.id))

    act(() => result.current.startNewChat())
    act(() => result.current.setModelOverride('gpt-4o'))
    expect(result.current.pendingModelOverride).toBe('gpt-4o')

    act(() => result.current.createSession({ title: 'typed' }))

    await waitFor(() => expect(result.current.currentSessionId).toBe(created.id))
    expect(sourceChatApi.createSession).toHaveBeenCalledWith(
      'source:xyz',
      expect.objectContaining({ title: 'typed', model_override: 'gpt-4o' })
    )
    expect(result.current.pendingModelOverride).toBeNull()
  })
})
