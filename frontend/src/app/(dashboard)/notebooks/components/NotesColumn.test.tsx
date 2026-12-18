import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NoteResponse } from '@/lib/types/api'
import { NotesColumn } from './NotesColumn'

interface MockNoteEditorDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  notebookId: string
  note?: NoteResponse
  onReferenceClick?: (type: string, id: string) => void
}

const { openModal } = vi.hoisted(() => ({ openModal: vi.fn() }))

vi.mock('@/lib/hooks/use-modal-manager', () => ({
  useModalManager: () => ({ openModal, closeModal: vi.fn(), modalType: null, modalId: null, isOpen: false }),
}))

vi.mock('./NoteEditorDialog', () => ({
  NoteEditorDialog: ({
    open,
    onOpenChange,
    notebookId,
    note,
    onReferenceClick,
  }: MockNoteEditorDialogProps) => (
    <div
      data-testid="note-editor-dialog"
      data-open={String(open)}
      data-notebook-id={notebookId}
      data-note-id={note?.id ?? ''}
    >
      <button onClick={() => onOpenChange(false)}>close editor</button>
      <button onClick={() => onReferenceClick?.('source', 'abc123')}>cite source</button>
      <button onClick={() => onReferenceClick?.('source_insight', 'q1')}>cite insight</button>
    </div>
  ),
}))

vi.mock('@/lib/hooks/use-notes', () => ({
  useDeleteNote: () => ({ isPending: false, mutateAsync: vi.fn() }),
}))

const columnsStore = vi.hoisted(() => ({ notesCollapsed: false }))

vi.mock('@/lib/stores/notebook-columns-store', () => ({
  useNotebookColumnsStore: () => ({
    notesCollapsed: columnsStore.notesCollapsed,
    toggleNotes: vi.fn(),
  }),
}))

const notebookId = 'notebook:123'
const existingNote: NoteResponse = {
  id: 'note:456',
  title: 'Existing note',
  content: 'Existing note content',
  note_type: 'human',
  created: '2026-01-01T00:00:00Z',
  updated: '2026-01-01T00:00:00Z',
}

function renderNotes(notes: NoteResponse[]) {
  render(
    <NotesColumn
      notes={notes}
      isLoading={false}
      notebookId={notebookId}
    />
  )
  return screen.getByTestId('note-editor-dialog')
}

describe('NotesColumn', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    columnsStore.notesCollapsed = false
  })

  it('honours the stored collapse preference by default (desktop columns)', () => {
    columnsStore.notesCollapsed = true
    render(<NotesColumn notes={[existingNote]} isLoading={false} notebookId={notebookId} />)

    expect(screen.queryByText('common.writeNote')).not.toBeInTheDocument()
  })

  it('ignores the stored collapse preference when not collapsible (mobile tabs)', () => {
    columnsStore.notesCollapsed = true
    render(
      <NotesColumn notes={[existingNote]} isLoading={false} notebookId={notebookId} collapsible={false} />
    )

    expect(screen.getByText('common.writeNote')).toBeInTheDocument()
  })

  it('opens, closes, and reopens the editor in create mode with loaded notes', () => {
    const editor = renderNotes([existingNote])

    fireEvent.click(screen.getByText('common.writeNote'))

    expect(editor).toHaveAttribute('data-open', 'true')
    expect(editor).toHaveAttribute('data-notebook-id', notebookId)
    expect(editor).toHaveAttribute('data-note-id', '')

    fireEvent.click(screen.getByText('close editor'))
    expect(editor).toHaveAttribute('data-open', 'false')

    fireEvent.click(screen.getByText('common.writeNote'))
    expect(editor).toHaveAttribute('data-open', 'true')
    expect(editor).toHaveAttribute('data-note-id', '')
  })

  it('opens the editor in create mode when the notes list is empty', () => {
    const editor = renderNotes([])

    fireEvent.click(screen.getByText('common.writeNote'))

    expect(editor).toHaveAttribute('data-open', 'true')
    expect(editor).toHaveAttribute('data-notebook-id', notebookId)
    expect(editor).toHaveAttribute('data-note-id', '')
  })

  it('clears the selected note before opening the editor in create mode', () => {
    const editor = renderNotes([existingNote])

    fireEvent.click(screen.getByText(existingNote.title!))
    expect(editor).toHaveAttribute('data-open', 'true')
    expect(editor).toHaveAttribute('data-note-id', existingNote.id)

    fireEvent.click(screen.getByText('close editor'))
    fireEvent.click(screen.getByText('common.writeNote'))

    expect(editor).toHaveAttribute('data-open', 'true')
    expect(editor).toHaveAttribute('data-note-id', '')
  })

  it('shows citation markers in the card preview as compact labels, not raw markers', () => {
    renderNotes([
      {
        ...existingNote,
        content: 'Unit 5 covers hashing [source:mqa344kts3n3xenye5hu], see also [note:abc].',
      },
    ])

    expect(
      screen.getByText('Unit 5 covers hashing [source], see also [note].', { exact: false })
    ).toBeInTheDocument()
    expect(screen.queryByText(/mqa344kts3n3xenye5hu/)).not.toBeInTheDocument()
  })

  it('maps a citation clicked in the note editor onto the matching modal', () => {
    const editor = renderNotes([existingNote])

    fireEvent.click(screen.getByText(existingNote.title!))
    expect(editor).toHaveAttribute('data-open', 'true')

    fireEvent.click(screen.getByText('cite source'))
    expect(openModal).toHaveBeenCalledWith('source', 'abc123')

    // source_insight maps onto the insight modal, as in the chat.
    fireEvent.click(screen.getByText('cite insight'))
    expect(openModal).toHaveBeenCalledWith('insight', 'q1')

    // The editor stays open, so unsaved edits survive the reference modal.
    expect(editor).toHaveAttribute('data-open', 'true')
  })
})
