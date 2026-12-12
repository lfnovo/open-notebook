import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AddExistingSourceDialog } from './AddExistingSourceDialog'
import { searchApi } from '@/lib/api/search'
import { sourcesApi } from '@/lib/api/sources'

vi.mock('use-debounce', () => ({
  useDebounce: (value: string) => [value],
}))

vi.mock('@/lib/api/search', () => ({
  searchApi: { search: vi.fn() },
}))

vi.mock('@/lib/api/sources', () => ({
  sourcesApi: { list: vi.fn() },
}))

const mutateAsync = vi.fn()
vi.mock('@/lib/hooks/use-sources', () => ({
  useSources: () => ({ data: [] }),
  useAddSourcesToNotebook: () => ({ mutateAsync, isPending: false }),
}))

const mockSearch = vi.mocked(searchApi.search)
const mockList = vi.mocked(sourcesApi.list)

const loadedSource = {
  id: 'source:loaded',
  title: 'Loaded source',
  asset: null,
  embedded: false,
  embedded_chunks: 0,
  insights_count: 0,
  created: '2026-01-01T00:00:00Z',
  updated: '2026-01-01T00:00:00Z',
}

describe('AddExistingSourceDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockList.mockResolvedValue([])
    mockSearch.mockResolvedValue({
      results: [
        {
          id: 'source:shared',
          parent_id: 'source:shared',
          title: 'Direct source match',
          final_score: 0.9,
          created: '2026-01-01T00:00:00Z',
          updated: '2026-01-01T00:00:00Z',
        },
        {
          id: 'source_insight:child',
          parent_id: 'source:shared',
          title: 'Insight from same source',
          final_score: 0.8,
          created: '2026-01-01T00:00:00Z',
          updated: '2026-01-01T00:00:00Z',
        },
      ],
      total_count: 2,
      search_type: 'text',
    })
  })

  it('shows a source only once when several search hits have the same parent', async () => {
    render(
      <AddExistingSourceDialog
        open={true}
        onOpenChange={vi.fn()}
        notebookId="notebook:1"
      />
    )

    fireEvent.change(screen.getByPlaceholderText('sources.searchPlaceholder'), {
      target: { value: 'shared' },
    })

    await waitFor(() => expect(mockSearch).toHaveBeenCalled())
    expect(screen.getByText('Direct source match')).toBeInTheDocument()
    expect(screen.queryByText('Insight from same source')).not.toBeInTheDocument()
  })

  it('shows the loaded sources when the query is empty', async () => {
    mockList.mockResolvedValue([loadedSource])

    render(
      <AddExistingSourceDialog
        open={true}
        onOpenChange={vi.fn()}
        notebookId="notebook:1"
      />
    )

    expect(await screen.findByText('Loaded source')).toBeInTheDocument()
    expect(mockSearch).not.toHaveBeenCalled()
  })

  it('shows an error, keeps the query, and hides the unfiltered list when search fails', async () => {
    mockList.mockResolvedValue([loadedSource])
    mockSearch.mockRejectedValue(new Error('search unavailable'))

    render(
      <AddExistingSourceDialog
        open={true}
        onOpenChange={vi.fn()}
        notebookId="notebook:1"
      />
    )

    expect(await screen.findByText('Loaded source')).toBeInTheDocument()
    const input = screen.getByPlaceholderText('sources.searchPlaceholder')
    fireEvent.change(input, { target: { value: 'shared' } })

    expect(await screen.findByText('sources.searchFailed')).toBeInTheDocument()
    expect(input).toHaveValue('shared')
    expect(screen.queryByText('Loaded source')).not.toBeInTheDocument()
  })

  it('clears the error when a later search succeeds', async () => {
    mockList.mockResolvedValue([])
    mockSearch
      .mockRejectedValueOnce(new Error('search unavailable'))
      .mockResolvedValueOnce({
        results: [
          {
            id: 'source:ok',
            parent_id: 'source:ok',
            title: 'Recovered source',
            final_score: 0.9,
            created: '2026-01-01T00:00:00Z',
            updated: '2026-01-01T00:00:00Z',
          },
        ],
        total_count: 1,
        search_type: 'text',
      })

    render(
      <AddExistingSourceDialog
        open={true}
        onOpenChange={vi.fn()}
        notebookId="notebook:1"
      />
    )

    await screen.findByText('sources.noNotebooksFound')
    const input = screen.getByPlaceholderText('sources.searchPlaceholder')
    fireEvent.change(input, { target: { value: 'shared' } })
    expect(await screen.findByText('sources.searchFailed')).toBeInTheDocument()

    fireEvent.change(input, { target: { value: 'shared source' } })

    expect(await screen.findByText('Recovered source')).toBeInTheDocument()
    expect(screen.queryByText('sources.searchFailed')).not.toBeInTheDocument()
  })

  it('ignores a failure from an older search that lands after a newer success', async () => {
    mockList.mockResolvedValue([])
    let rejectFirst: (error: Error) => void = () => {}
    const firstSearch = new Promise<never>((_, reject) => {
      rejectFirst = reject
    })
    mockSearch
      .mockReturnValueOnce(firstSearch)
      .mockResolvedValueOnce({
        results: [
          {
            id: 'source:new',
            parent_id: 'source:new',
            title: 'Newer source',
            final_score: 0.9,
            created: '2026-01-01T00:00:00Z',
            updated: '2026-01-01T00:00:00Z',
          },
        ],
        total_count: 1,
        search_type: 'text',
      })

    render(
      <AddExistingSourceDialog
        open={true}
        onOpenChange={vi.fn()}
        notebookId="notebook:1"
      />
    )

    await screen.findByText('sources.noNotebooksFound')
    const input = screen.getByPlaceholderText('sources.searchPlaceholder')
    fireEvent.change(input, { target: { value: 'first' } })
    await waitFor(() => expect(mockSearch).toHaveBeenCalledTimes(1))

    fireEvent.change(input, { target: { value: 'second' } })
    expect(await screen.findByText('Newer source')).toBeInTheDocument()

    rejectFirst(new Error('late failure'))
    await new Promise(resolve => setTimeout(resolve, 0))

    expect(screen.queryByText('sources.searchFailed')).not.toBeInTheDocument()
    expect(screen.getByText('Newer source')).toBeInTheDocument()
  })

  it('keeps search results when the initial source load finishes later', async () => {
    let resolveList: () => void = () => {}
    mockList.mockReturnValue(
      new Promise(resolve => {
        resolveList = () => resolve([loadedSource])
      })
    )
    mockSearch
      .mockResolvedValueOnce({
        results: [
          {
            id: 'source:shared',
            parent_id: 'source:shared',
            title: 'Direct source match',
            final_score: 0.9,
            created: '2026-01-01T00:00:00Z',
            updated: '2026-01-01T00:00:00Z',
          },
        ],
        total_count: 1,
        search_type: 'text',
      })
      // The list load re-runs the query; this never-settling search must not replace the results.
      .mockReturnValueOnce(new Promise<never>(() => {}))

    render(
      <AddExistingSourceDialog
        open={true}
        onOpenChange={vi.fn()}
        notebookId="notebook:1"
      />
    )

    const input = screen.getByPlaceholderText('sources.searchPlaceholder')
    fireEvent.change(input, { target: { value: 'shared' } })
    expect(await screen.findByText('Direct source match')).toBeInTheDocument()

    resolveList()

    await waitFor(() => expect(mockSearch).toHaveBeenCalledTimes(2))
    expect(screen.getByText('Direct source match')).toBeInTheDocument()
    expect(screen.queryByText('Loaded source')).not.toBeInTheDocument()
  })
})
