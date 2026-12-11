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

  it('shows an error instead of falling back to the unfiltered list when search fails', async () => {
    mockList.mockResolvedValue([
      {
        id: 'source:unfiltered',
        title: 'Unfiltered Source',
        topics: [],
        asset: null,
        embedded: false,
        embedded_chunks: 0,
        insights_count: 0,
        created: '2026-01-01T00:00:00Z',
        updated: '2026-01-01T00:00:00Z',
      },
    ])
    mockSearch.mockRejectedValue(new Error('Network error'))

    render(
      <AddExistingSourceDialog
        open={true}
        onOpenChange={vi.fn()}
        notebookId="notebook:1"
      />
    )

    await waitFor(() => expect(screen.getByText('Unfiltered Source')).toBeInTheDocument())

    const input = screen.getByPlaceholderText('sources.searchPlaceholder') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'missing' } })

    await waitFor(() => expect(mockSearch).toHaveBeenCalled())
    expect(screen.getByRole('alert')).toHaveTextContent('sources.searchFailed')
    expect(screen.queryByText('Unfiltered Source')).not.toBeInTheDocument()
    expect(input.value).toBe('missing')

    fireEvent.change(input, { target: { value: '' } })
    await waitFor(() => expect(screen.getByText('Unfiltered Source')).toBeInTheDocument())
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('keeps search results when reopening refreshes the full source list', async () => {
    const props = { onOpenChange: vi.fn(), notebookId: 'notebook:1' }
    const { rerender } = render(<AddExistingSourceDialog {...props} open />)

    fireEvent.change(screen.getByPlaceholderText('sources.searchPlaceholder'), {
      target: { value: 'shared' },
    })
    await screen.findByText('Direct source match')

    rerender(<AddExistingSourceDialog {...props} open={false} />)
    mockList.mockResolvedValue([{
      id: 'source:unfiltered',
      title: 'Refreshed unfiltered source',
      topics: [],
      asset: null,
      embedded: false,
      embedded_chunks: 0,
      insights_count: 0,
      created: '2026-01-01T00:00:00Z',
      updated: '2026-01-01T00:00:00Z',
    }])

    rerender(<AddExistingSourceDialog {...props} open />)
    await waitFor(() => expect(mockList).toHaveBeenCalledTimes(2))
    expect(screen.getByPlaceholderText('sources.searchPlaceholder')).toHaveValue('shared')
    expect(screen.getByText('Direct source match')).toBeInTheDocument()
    expect(screen.queryByText('Refreshed unfiltered source')).not.toBeInTheDocument()

    fireEvent.change(screen.getByPlaceholderText('sources.searchPlaceholder'), {
      target: { value: '' },
    })
    await screen.findByText('Refreshed unfiltered source')
  })

  it('ignores stale search failures after a newer successful search', async () => {
    let rejectStale: ((error: Error) => void) | undefined
    mockSearch
      .mockImplementationOnce(() => new Promise((_, reject) => { rejectStale = reject }) as never)
      .mockResolvedValueOnce({
        results: [
          {
            id: 'source:new',
            parent_id: 'source:new',
            title: 'Fresh source match',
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

    const input = screen.getByPlaceholderText('sources.searchPlaceholder') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'old' } })
    await waitFor(() => expect(mockSearch).toHaveBeenCalledTimes(1))

    fireEvent.change(input, { target: { value: 'new' } })
    await waitFor(() => expect(mockSearch).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.getByText('Fresh source match')).toBeInTheDocument())

    rejectStale?.(new Error('stale failure'))

    await waitFor(() => {
      expect(screen.getByText('Fresh source match')).toBeInTheDocument()
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    })
  })

  it('ignores stale search failures after the query is cleared', async () => {
    mockList.mockResolvedValue([
      {
        id: 'source:unfiltered',
        title: 'Unfiltered Source',
        topics: [],
        asset: null,
        embedded: false,
        embedded_chunks: 0,
        insights_count: 0,
        created: '2026-01-01T00:00:00Z',
        updated: '2026-01-01T00:00:00Z',
      },
    ])

    let rejectStale: ((error: Error) => void) | undefined
    mockSearch.mockImplementationOnce(() => new Promise((_, reject) => { rejectStale = reject }) as never)

    render(
      <AddExistingSourceDialog
        open={true}
        onOpenChange={vi.fn()}
        notebookId="notebook:1"
      />
    )

    await waitFor(() => expect(screen.getByText('Unfiltered Source')).toBeInTheDocument())

    const input = screen.getByPlaceholderText('sources.searchPlaceholder') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'old' } })
    await waitFor(() => expect(mockSearch).toHaveBeenCalledTimes(1))

    fireEvent.change(input, { target: { value: '' } })
    await waitFor(() => expect(screen.getByText('Unfiltered Source')).toBeInTheDocument())

    rejectStale?.(new Error('stale failure'))

    await waitFor(() => {
      expect(screen.getByText('Unfiltered Source')).toBeInTheDocument()
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    })
  })
})
