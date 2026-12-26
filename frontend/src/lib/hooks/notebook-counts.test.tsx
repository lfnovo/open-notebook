import { ReactNode } from 'react'
import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { useNotebooks } from './use-notebooks'
import { useCreateNote, useDeleteNote } from './use-notes'
import { useSaveInsightAsNote } from './use-insights'
import {
  useAddSourcesToNotebook,
  useCreateSource,
  useDeleteSource,
  useRemoveSourceFromNotebook,
} from './use-sources'

const notebooksApi = vi.hoisted(() => ({ list: vi.fn(), addSource: vi.fn(), removeSource: vi.fn() }))
const notesApi = vi.hoisted(() => ({ create: vi.fn(), delete: vi.fn() }))
const sourcesApi = vi.hoisted(() => ({ create: vi.fn(), delete: vi.fn() }))
const insightsApi = vi.hoisted(() => ({ saveAsNote: vi.fn() }))

vi.mock('@/lib/api/notebooks', () => ({ notebooksApi }))
vi.mock('@/lib/api/notes', () => ({ notesApi }))
vi.mock('@/lib/api/sources', () => ({ sourcesApi }))
vi.mock('@/lib/api/insights', () => ({ insightsApi }))
vi.mock('@/lib/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }))

type Counts = { source_count: number; note_count: number }

// What the API would count for the notebook now.
let server: Counts

function setup() {
  // Same staleTime as the app's query client, so a cached list is reused on mount.
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 5 * 60 * 1000 } },
  })
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )
  return { wrapper }
}

// Each case renders the hook a page uses and returns the change it makes.
const cases: { name: string; useChange: () => () => Promise<unknown>; expected: Counts }[] = [
  {
    name: 'a note is written',
    useChange: () => {
      const m = useCreateNote()
      return () => m.mutateAsync({ content: 'Tomatoes need sun', notebook_id: 'notebook:garden' })
    },
    expected: { source_count: 1, note_count: 2 },
  },
  {
    name: 'an insight is saved as a note',
    useChange: () => {
      const m = useSaveInsightAsNote()
      return () => m.mutateAsync({ insightId: 'source_insight:1', notebookId: 'notebook:garden' })
    },
    expected: { source_count: 1, note_count: 2 },
  },
  {
    name: 'a note is deleted',
    useChange: () => {
      const m = useDeleteNote()
      return () => m.mutateAsync('note:1')
    },
    expected: { source_count: 1, note_count: 0 },
  },
  {
    name: 'a source is added',
    useChange: () => {
      const m = useCreateSource()
      return () => m.mutateAsync({ type: 'text', content: 'Loam', notebooks: ['notebook:garden'] })
    },
    expected: { source_count: 2, note_count: 1 },
  },
  {
    name: 'a source is deleted',
    useChange: () => {
      const m = useDeleteSource()
      return () => m.mutateAsync('source:soil')
    },
    expected: { source_count: 0, note_count: 1 },
  },
  {
    name: 'existing sources are added',
    useChange: () => {
      const m = useAddSourcesToNotebook()
      return () => m.mutateAsync({ notebookId: 'notebook:garden', sourceIds: ['source:tomatoes'] })
    },
    expected: { source_count: 2, note_count: 1 },
  },
  {
    name: 'a source is removed from the notebook',
    useChange: () => {
      const m = useRemoveSourceFromNotebook()
      return () => m.mutateAsync({ notebookId: 'notebook:garden', sourceId: 'source:soil' })
    },
    expected: { source_count: 0, note_count: 1 },
  },
]

describe('notebook counts after changing notes and sources', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    server = { source_count: 1, note_count: 1 }
    notebooksApi.list.mockImplementation(async () => [
      { id: 'notebook:garden', name: 'Garden planning', ...server },
    ])
    const sourceAdded = async () => { server.source_count += 1 }
    const sourceGone = async () => { server.source_count -= 1 }
    notesApi.create.mockImplementation(async () => { server.note_count += 1; return { id: 'note:2' } })
    notesApi.delete.mockImplementation(async () => { server.note_count -= 1 })
    insightsApi.saveAsNote.mockImplementation(async () => { server.note_count += 1; return { id: 'note:3' } })
    sourcesApi.create.mockImplementation(async () => { await sourceAdded(); return { id: 'source:new' } })
    sourcesApi.delete.mockImplementation(sourceGone)
    notebooksApi.addSource.mockImplementation(sourceAdded)
    notebooksApi.removeSource.mockImplementation(sourceGone)
  })

  it.each(cases)('shows new counts on the notebooks list after $name', async ({ useChange, expected }) => {
    const { wrapper } = setup()

    // Open the notebooks list, then leave it.
    const list = renderHook(() => useNotebooks(false), { wrapper })
    await waitFor(() => expect(list.result.current.data?.[0]).toMatchObject({ source_count: 1, note_count: 1 }))
    list.unmount()

    // Change the notebook from its own page.
    const { result } = renderHook(useChange, { wrapper })
    await act(async () => {
      await result.current()
    })

    // Come back to the list.
    const back = renderHook(() => useNotebooks(false), { wrapper })
    await waitFor(() => expect(back.result.current.data?.[0]).toMatchObject(expected))
  })
})
