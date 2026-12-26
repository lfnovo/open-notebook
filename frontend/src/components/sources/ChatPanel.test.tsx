import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ChatPanel } from './ChatPanel'

// useTranslation is mocked globally in setup.ts (t returns the key string)

vi.mock('@/lib/hooks/use-modal-manager', () => ({
  useModalManager: () => ({ openModal: vi.fn() }),
}))

const modelDefaults = vi.hoisted(() => ({
  current: { default_chat_model: 'model:chat' } as { default_chat_model: string | null } | undefined,
}))

vi.mock('@/lib/hooks/use-models', () => ({
  useModelDefaults: () => ({ data: modelDefaults.current }),
}))

// Keep the message-content deps light for this composer-focused test.
vi.mock('@/components/sources/MessageActions', () => ({
  MessageActions: () => null,
}))

describe('ChatPanel composer', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // jsdom does not implement scrollIntoView (used by the auto-scroll effect).
    window.HTMLElement.prototype.scrollIntoView = vi.fn()
  })

  const getTextarea = () => screen.getByRole('textbox') as HTMLTextAreaElement

  // Sending without any chat model can only fail (#1403).
  it('does not send when no chat model is configured', () => {
    modelDefaults.current = { default_chat_model: null }
    const onSendMessage = vi.fn().mockResolvedValue(true)
    try {
      const { rerender } = render(
        <ChatPanel messages={[]} isStreaming={false} contextIndicators={null} onSendMessage={onSendMessage} />
      )
      fireEvent.change(getTextarea(), { target: { value: 'hello' } })

      const sendButton = screen.getByRole('button', { name: 'chat.send' })
      expect(sendButton).toBeDisabled()
      expect(screen.getByText('chat.noChatModel')).toBeInTheDocument()
      fireEvent.keyDown(getTextarea(), { key: 'Enter', ctrlKey: true, metaKey: true })
      expect(onSendMessage).not.toHaveBeenCalled()

      // A per-session override is enough
      rerender(
        <ChatPanel
          messages={[]}
          isStreaming={false}
          contextIndicators={null}
          onSendMessage={onSendMessage}
          modelOverride="model:override"
        />
      )
      expect(screen.getByRole('button', { name: 'chat.send' })).toBeEnabled()
    } finally {
      modelDefaults.current = { default_chat_model: 'model:chat' }
    }
  })

  it('sends the typed message and clears the input on send-button click', () => {
    const onSendMessage = vi.fn().mockResolvedValue(true)
    render(
      <ChatPanel
        messages={[]}
        isStreaming={false}
        contextIndicators={null}
        onSendMessage={onSendMessage}
      />
    )

    const textarea = getTextarea()
    fireEvent.change(textarea, { target: { value: '  hello world  ' } })

    const sendButton = screen.getByRole('button')
    fireEvent.click(sendButton)

    expect(onSendMessage).toHaveBeenCalledTimes(1)
    expect(onSendMessage).toHaveBeenCalledWith('hello world', undefined)
    expect(textarea.value).toBe('')
  })

  // The input used to be cleared before the send finished, so a failed send
  // lost the typed text (#1391).
  it('puts the message back in the input when sending fails', async () => {
    const onSendMessage = vi.fn().mockResolvedValue(false)
    render(
      <ChatPanel
        messages={[]}
        isStreaming={false}
        contextIndicators={null}
        onSendMessage={onSendMessage}
      />
    )

    const textarea = getTextarea()
    fireEvent.change(textarea, { target: { value: 'hello world' } })
    fireEvent.click(screen.getByRole('button'))

    expect(textarea.value).toBe('')
    await waitFor(() => expect(textarea.value).toBe('hello world'))
  })

  // The first send of a new chat leaves the input enabled while the session is
  // created, and a failure used to overwrite anything typed meanwhile (#1391).
  it('keeps text typed while a failed send was pending', async () => {
    let finishSend!: (sent: boolean) => void
    const onSendMessage = vi.fn(() => new Promise<boolean>(resolve => { finishSend = resolve }))
    render(
      <ChatPanel
        messages={[]}
        isStreaming={false}
        contextIndicators={null}
        onSendMessage={onSendMessage}
      />
    )

    const textarea = getTextarea()
    fireEvent.change(textarea, { target: { value: 'first message' } })
    fireEvent.click(screen.getByRole('button'))
    fireEvent.change(textarea, { target: { value: 'typed while pending' } })
    await act(async () => finishSend(false))

    expect(textarea.value).toBe('typed while pending')
  })

  it('sends on Cmd+Enter on macOS', () => {
    const uaSpy = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'
    )
    const onSendMessage = vi.fn().mockResolvedValue(true)
    render(
      <ChatPanel
        messages={[]}
        isStreaming={false}
        contextIndicators={null}
        onSendMessage={onSendMessage}
      />
    )

    const textarea = getTextarea()
    fireEvent.change(textarea, { target: { value: 'via cmd' } })
    fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true, ctrlKey: false })

    expect(onSendMessage).toHaveBeenCalledWith('via cmd', undefined)
    expect(textarea.value).toBe('')
    uaSpy.mockRestore()
  })

  it('sends on Ctrl+Enter on non-macOS', () => {
    const uaSpy = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'
    )
    const onSendMessage = vi.fn().mockResolvedValue(true)
    render(
      <ChatPanel
        messages={[]}
        isStreaming={false}
        contextIndicators={null}
        onSendMessage={onSendMessage}
      />
    )

    const textarea = getTextarea()
    fireEvent.change(textarea, { target: { value: 'via ctrl' } })
    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true, metaKey: false })

    expect(onSendMessage).toHaveBeenCalledWith('via ctrl', undefined)
    expect(textarea.value).toBe('')
    uaSpy.mockRestore()
  })

  it('does not send while streaming, but keeps the draft for type-ahead', () => {
    const onSendMessage = vi.fn()
    render(
      <ChatPanel
        messages={[]}
        isStreaming={true}
        contextIndicators={null}
        onSendMessage={onSendMessage}
        onStop={vi.fn()}
      />
    )

    const textarea = getTextarea()
    // The input stays editable so the next question can be typed ahead, but
    // the Enter press is ignored until the turn ends — nothing is queued.
    expect(textarea.disabled).toBe(false)
    fireEvent.change(textarea, { target: { value: 'next question' } })
    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true })

    expect(onSendMessage).not.toHaveBeenCalled()
    expect(textarea.value).toBe('next question')
  })

  it('shows a Stop button while streaming when a stop handler exists', () => {
    const onStop = vi.fn()
    render(
      <ChatPanel
        messages={[]}
        isStreaming={true}
        contextIndicators={null}
        onSendMessage={vi.fn()}
        onStop={onStop}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'chat.stop' }))
    expect(onStop).toHaveBeenCalledTimes(1)
  })

  it('keeps the spinner when there is no stop handler (source chat)', () => {
    render(
      <ChatPanel
        messages={[]}
        isStreaming={true}
        contextIndicators={null}
        onSendMessage={vi.fn()}
      />
    )

    expect(screen.queryByRole('button', { name: 'chat.stop' })).toBeNull()
    // The Send button stands in as the spinner, and stays disabled while the
    // turn streams.
    expect(screen.getByRole('button', { name: 'chat.send' })).toBeDisabled()
  })
})

describe('ChatPanel sessions button', () => {
  beforeEach(() => {
    window.HTMLElement.prototype.scrollIntoView = vi.fn()
  })

  // Switching sessions mid-reply showed the old session's messages under the
  // new one (#1391), so the button waits until the reply is done.
  it('is disabled while a reply is streaming', () => {
    const props = {
      messages: [],
      contextIndicators: null,
      onSendMessage: vi.fn(),
      sessions: [],
      onSelectSession: vi.fn(),
      onCreateSession: vi.fn(),
      onDeleteSession: vi.fn(),
    }
    const { rerender } = render(<ChatPanel {...props} isStreaming={false} />)
    const sessionsButton = screen.getByRole('button', { name: /chat.sessions/ })
    expect(sessionsButton).toBeEnabled()

    rerender(<ChatPanel {...props} isStreaming={true} />)
    expect(sessionsButton).toBeDisabled()
  })
})

describe('ChatPanel new chat button', () => {
  beforeEach(() => {
    window.HTMLElement.prototype.scrollIntoView = vi.fn()
  })

  const props = {
    messages: [],
    contextIndicators: null,
    onSendMessage: vi.fn(),
  }

  it('is not rendered without a handler', () => {
    render(<ChatPanel {...props} isStreaming={false} />)
    expect(screen.queryByRole('button', { name: /chat.newChat/ })).toBeNull()
  })

  // Clearing mid-reply would drop the answer that is still arriving (#1713).
  it('clears the thread on click and waits until the reply is done', () => {
    const onNewChat = vi.fn()
    const { rerender } = render(<ChatPanel {...props} isStreaming={false} onNewChat={onNewChat} />)

    fireEvent.click(screen.getByRole('button', { name: /chat.newChat/ }))
    expect(onNewChat).toHaveBeenCalledTimes(1)

    rerender(<ChatPanel {...props} isStreaming={true} onNewChat={onNewChat} />)
    expect(screen.getByRole('button', { name: /chat.newChat/ })).toBeDisabled()
  })

  // The labels collapse to icons below `sm`, so both actions need an explicit
  // accessible name.
  it('keeps an accessible name when the label is collapsed', () => {
    render(
      <ChatPanel
        {...props}
        isStreaming={false}
        onNewChat={vi.fn()}
        sessions={[]}
        onSelectSession={vi.fn()}
        onCreateSession={vi.fn()}
        onDeleteSession={vi.fn()}
      />
    )
    expect(screen.getByRole('button', { name: 'chat.newChat' }))
      .toHaveAttribute('aria-label', 'chat.newChat')
    expect(screen.getByRole('button', { name: 'chat.sessions' }))
      .toHaveAttribute('aria-label', 'chat.sessions')
  })
})
