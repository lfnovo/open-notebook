import { render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import i18n from '@/lib/i18n'
import { NotebookResponse, NoteResponse } from '@/lib/types/api'
import { ContentSelectionPanel } from './ContentSelectionPanel'

vi.unmock('@/lib/hooks/use-translation')

const notebook = { id: 'notebook:one', name: 'Notebook', source_count: 0, note_count: 1 } as NotebookResponse
const note = {
  id: 'note:one', title: 'My note', created: '2026-12-01T09:00:00', updated: '2026-12-03T15:04:00',
} as NoteResponse

describe('ContentSelectionPanel', () => {
  it.each([
    ['en-US', 'Updated: Dec 3, 2026, 3:04 PM'],
    ['fr-FR', 'Mis à jour: 3 déc. 2026, 15:04'],
  ])('shows when a note was updated in the interface language (%s)', async (language, expected) => {
    await i18n.changeLanguage(language)
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ContentSelectionPanel
          notebooks={[notebook]}
          isLoading={false}
          selectedNotebookSummaries={[{ notebookId: notebook.id, sources: 0, notes: 0 }]}
          tokenCount={0}
          charCount={0}
          expandedNotebooks={[notebook.id]}
          setExpandedNotebooks={vi.fn()}
          selections={{}}
          sourcesByNotebook={{}}
          notesByNotebook={{ [notebook.id]: [note] }}
          fetchingNotebookIds={new Set()}
          onNotebookToggle={vi.fn()}
          onSourceModeChange={vi.fn()}
          onNoteToggle={vi.fn()}
        />
      </QueryClientProvider>
    )

    expect(screen.getByText('My note').nextElementSibling?.textContent).toBe(expected)
  })
})
