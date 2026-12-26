import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NoteEditorDialog } from './NoteEditorDialog'
import { useNote } from '@/lib/hooks/use-notes'

const { updateNote } = vi.hoisted(() => ({ updateNote: vi.fn() }))

// useTranslation is mocked globally in setup.ts (t returns the key string)

vi.mock('@/lib/hooks/use-notes', () => ({
  useNote: vi.fn(),
  useCreateNote: () => ({ isPending: false, mutateAsync: vi.fn() }),
  useUpdateNote: () => ({ isPending: false, mutateAsync: updateNote }),
}))

vi.mock('@/components/ui/markdown-editor', () => ({
  MarkdownEditor: ({
    value,
    onChange,
    onReferenceClick,
  }: {
    value: string
    onChange?: (value: string) => void
    onReferenceClick?: (type: string, id: string) => void
  }) => (
    <div>
      <textarea
        data-testid="markdown-editor"
        value={value}
        onChange={(event) => onChange?.(event.target.value)}
      />
      <button type="button" onClick={() => onReferenceClick?.('source', 'abc123')}>
        cite source
      </button>
      <button type="button" onClick={() => onReferenceClick?.('source_insight', 'q1')}>
        cite insight
      </button>
    </div>
  ),
}))

const mockUseNote = vi.mocked(useNote)

const notFoundError = Object.assign(new Error('Request failed with status code 404'), {
  isAxiosError: true,
  response: { status: 404 },
})

const networkError = Object.assign(new Error('Network Error'), {
  isAxiosError: true,
  response: undefined,
})

type UseNoteResult = ReturnType<typeof useNote>

const asResult = (value: Partial<UseNoteResult>) => value as UseNoteResult

function renderDialog(props: Partial<Parameters<typeof NoteEditorDialog>[0]> = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <NoteEditorDialog
        open={true}
        onOpenChange={vi.fn()}
        notebookId=""
        note={{ id: 'note-1', title: null, content: null }}
        {...props}
      />
    </QueryClientProvider>
  )
}

describe('NoteEditorDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('shows the shared not-found state instead of the editor when the note returns 404', () => {
    mockUseNote.mockReturnValue(
      asResult({ data: undefined, isLoading: false, isError: true, error: notFoundError })
    )

    renderDialog()

    expect(screen.getByTestId('content-unavailable')).toBeInTheDocument()
    expect(screen.getByText('common.contentUnavailable.notFoundTitle')).toBeInTheDocument()
    // The editor is gated: no ghost editing or saving
    expect(screen.queryByTestId('markdown-editor')).not.toBeInTheDocument()
    expect(screen.queryByText('sources.saveNote')).not.toBeInTheDocument()
  })

  it('shows the shared load-error state for non-404 failures', () => {
    mockUseNote.mockReturnValue(
      asResult({ data: undefined, isLoading: false, isError: true, error: networkError })
    )

    renderDialog()

    expect(screen.getByText('common.contentUnavailable.errorTitle')).toBeInTheDocument()
    expect(screen.queryByTestId('markdown-editor')).not.toBeInTheDocument()
  })

  it('closes the dialog from the not-found state close button', () => {
    mockUseNote.mockReturnValue(
      asResult({ data: undefined, isLoading: false, isError: true, error: notFoundError })
    )
    const onOpenChange = vi.fn()

    renderDialog({ onOpenChange })

    within(screen.getByTestId('content-unavailable')).getByText('common.close').click()
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('renders the editor when the note loads successfully', () => {
    mockUseNote.mockReturnValue(
      asResult({
        data: {
          id: 'note-1',
          title: 'My note',
          content: 'Note body',
          note_type: 'human',
          created: '2026-01-01T00:00:00Z',
          updated: '2026-01-01T00:00:00Z',
        } as UseNoteResult['data'],
        isLoading: false,
        isError: false,
        error: null,
      })
    )

    renderDialog()

    expect(screen.getByTestId('markdown-editor')).toBeInTheDocument()
    expect(screen.getByText('sources.saveNote')).toBeInTheDocument()
    expect(screen.queryByTestId('content-unavailable')).not.toBeInTheDocument()
  })

  it('forwards a citation click from the preview without closing the dialog', () => {
    mockUseNote.mockReturnValue(
      asResult({
        data: {
          id: 'note-1',
          title: 'My note',
          content: 'From [source:abc123] and [source_insight:q1]',
          note_type: 'ai',
          created: '2026-01-01T00:00:00Z',
          updated: '2026-01-01T00:00:00Z',
        } as UseNoteResult['data'],
        isLoading: false,
        isError: false,
        error: null,
      })
    )
    const onOpenChange = vi.fn()
    const onReferenceClick = vi.fn()

    renderDialog({ onOpenChange, onReferenceClick })

    screen.getByText('cite source').click()
    expect(onReferenceClick).toHaveBeenCalledWith('source', 'abc123')

    screen.getByText('cite insight').click()
    expect(onReferenceClick).toHaveBeenCalledWith('source_insight', 'q1')

    // The dialog must stay open, so unsaved edits survive the reference modal.
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  const mockLoadedNote = () =>
    mockUseNote.mockReturnValue(
      asResult({
        data: {
          id: 'note-1',
          title: 'My note',
          content: 'Note body',
          note_type: 'human',
          created: '2026-01-01T00:00:00Z',
          updated: '2026-01-01T00:00:00Z',
        } as UseNoteResult['data'],
        isLoading: false,
        isError: false,
        error: null,
      })
    )

  const renderLoadedNote = (onOpenChange: (open: boolean) => void = vi.fn()) => {
    mockLoadedNote()
    renderDialog({ onOpenChange })
    return onOpenChange
  }

  it('control: still closes immediately when there are no unsaved edits', () => {
    const onOpenChange = renderLoadedNote()

    fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }))

    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(screen.queryByText('notebooks.unsavedNoteTitle')).not.toBeInTheDocument()
  })

  it('asks before discarding unsaved content edits', () => {
    const onOpenChange = renderLoadedNote()

    fireEvent.change(screen.getByTestId('markdown-editor'), { target: { value: 'Edited body' } })
    fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }))

    expect(onOpenChange).not.toHaveBeenCalled()
    expect(screen.getByText('notebooks.unsavedNoteTitle')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'notebooks.discardChanges' }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('counts an edited title as an unsaved change', () => {
    const onOpenChange = renderLoadedNote()

    fireEvent.click(screen.getByRole('button', { name: 'My note' }))
    const titleInput = screen.getByDisplayValue('My note')
    fireEvent.change(titleInput, { target: { value: 'Renamed note' } })
    fireEvent.keyDown(titleInput, { key: 'Enter' })

    fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }))

    expect(onOpenChange).not.toHaveBeenCalled()
    expect(screen.getByText('notebooks.unsavedNoteTitle')).toBeInTheDocument()
  })

  it('control: saves and closes without asking about unsaved changes', async () => {
    const onOpenChange = renderLoadedNote()

    fireEvent.change(screen.getByTestId('markdown-editor'), { target: { value: 'Edited body' } })
    fireEvent.click(screen.getByRole('button', { name: 'sources.saveNote' }))

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    expect(screen.queryByText('notebooks.unsavedNoteTitle')).not.toBeInTheDocument()
  })

  it.each([
    ['cleared', '', 'sources.untitledNote'],
    ['renamed', 'Renamed note', 'Renamed note'],
  ])('saves a %s title', async (_action, title, shown) => {
    renderLoadedNote()

    fireEvent.click(screen.getByRole('button', { name: 'My note' }))
    const titleInput = screen.getByDisplayValue('My note')
    fireEvent.change(titleInput, { target: { value: title } })
    fireEvent.keyDown(titleInput, { key: 'Enter' })
    expect(await screen.findByRole('button', { name: shown })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'sources.saveNote' }))

    await waitFor(() =>
      expect(updateNote).toHaveBeenCalledWith({
        id: 'note:note-1',
        data: { title, content: 'Note body' },
      })
    )
  })

  it('warns the browser on unload only while there are unsaved edits', () => {
    renderLoadedNote()

    const cleanUnload = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(cleanUnload)
    expect(cleanUnload.defaultPrevented).toBe(false)

    fireEvent.change(screen.getByTestId('markdown-editor'), { target: { value: 'Edited body' } })

    const dirtyUnload = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(dirtyUnload)
    expect(dirtyUnload.defaultPrevented).toBe(true)
  })

  it('keeps unsaved edits when re-rendered with an equal note object', () => {
    mockLoadedNote()
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    // Like ModalProvider, pass a fresh `note` object on every render.
    const renderWithFreshNote = () => (
      <QueryClientProvider client={queryClient}>
        <NoteEditorDialog
          open={true}
          onOpenChange={vi.fn()}
          notebookId=""
          note={{ id: 'note-1', title: null, content: null }}
        />
      </QueryClientProvider>
    )
    const { rerender } = render(renderWithFreshNote())

    fireEvent.change(screen.getByTestId('markdown-editor'), { target: { value: 'Edited body' } })
    rerender(renderWithFreshNote())

    expect(screen.getByTestId('markdown-editor')).toHaveValue('Edited body')
  })

  it('drops unsaved edits when another note with the same values opens', () => {
    mockLoadedNote()
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const renderNote = (id: string) => (
      <QueryClientProvider client={queryClient}>
        <NoteEditorDialog
          open={true}
          onOpenChange={vi.fn()}
          notebookId=""
          note={{ id, title: null, content: null }}
        />
      </QueryClientProvider>
    )
    const { rerender } = render(renderNote('note-1'))

    fireEvent.change(screen.getByTestId('markdown-editor'), { target: { value: 'Edited body' } })
    // The mocked fetch returns the same title and content for any id.
    rerender(renderNote('note-2'))

    expect(screen.getByTestId('markdown-editor')).toHaveValue('Note body')
  })

  it('asks before discarding on Escape instead of closing', () => {
    const onOpenChange = renderLoadedNote()

    fireEvent.change(screen.getByTestId('markdown-editor'), { target: { value: 'Edited body' } })
    fireEvent.keyDown(document.body, { key: 'Escape' })

    expect(onOpenChange).not.toHaveBeenCalled()
    expect(screen.getByText('notebooks.unsavedNoteTitle')).toBeInTheDocument()
  })
})
