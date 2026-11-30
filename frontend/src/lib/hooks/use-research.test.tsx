import { ReactNode } from 'react'
import { renderHook, waitFor, act } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { useResearch } from './use-research'
import { researchApi } from '@/lib/api/research'
import { QUERY_KEYS } from '@/lib/api/query-client'
import {
  ResearchCandidate,
  ResearchCandidatesResponse,
  ResearchJobResponse,
} from '@/lib/types/api'

const { toastMock } = vi.hoisted(() => ({ toastMock: vi.fn() }))

vi.mock('@/lib/api/research', () => ({
  researchApi: {
    search: vi.fn(),
    candidates: vi.fn(),
    import: vi.fn(),
  },
}))

vi.mock('@/lib/hooks/use-translation', () => ({
  useTranslation: () => ({ t: (key: string) => key, language: 'en-US' }),
}))

vi.mock('@/lib/hooks/use-toast', () => ({
  useToast: () => ({ toast: toastMock }),
}))

const job = (id: string): ResearchJobResponse => ({ job_id: id, status: 'queued' })

const candidate = (id: string, overrides: Partial<ResearchCandidate> = {}): ResearchCandidate => ({
  id: `research_candidate:${id}`,
  url: `https://example.com/${id}`,
  title: `Result ${id}`,
  domain: 'example.com',
  excerpt: `Excerpt for ${id}`,
  already_imported: false,
  fetch_status: 'ok',
  ...overrides,
})

/**
 * Runs the search flow against real timers: the hook is given a short poll
 * interval, so RTL's waitFor observes each poll without fake-timer plumbing.
 */
function setup(polls: ResearchCandidatesResponse[]) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries')
  let pollIndex = 0
  vi.mocked(researchApi.candidates).mockImplementation(async () => {
    const next = polls[Math.min(pollIndex, polls.length - 1)]
    pollIndex += 1
    return next
  })
  const hook = renderHook(() => useResearch('notebook:1', { pollIntervalMs: 15 }), {
    wrapper: function Wrapper({ children }: { children: ReactNode }) {
      return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    },
  })
  return { ...hook, invalidateSpy, queryClient }
}

describe('useResearch', () => {
  beforeEach(() => {
    toastMock.mockClear()
    vi.mocked(researchApi.search).mockResolvedValue(job('command:1'))
    vi.mocked(researchApi.import).mockResolvedValue(job('command:2'))
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  it('submits the search with the notebook id and UI language', async () => {
    const { result } = setup([
      { query: 'q', status: 'running', candidates: [] },
      { query: 'q', status: 'completed', candidates: [] },
    ])
    await act(async () => {
      result.current.startSearch({ query: '  black holes  ' })
      await Promise.resolve()
    })

    await waitFor(() => expect(result.current.jobId).toBe('command:1'))

    expect(researchApi.search).toHaveBeenCalledWith({
      query: '  black holes  ',
      notebook_id: 'notebook:1',
      count: undefined,
      language: 'en-US',
      time_range: null,
    })
    expect(result.current.isPolling).toBe(true)
  })

  it('keeps polling while the job is pending', async () => {
    const { result } = setup([{ query: 'q', status: 'running', candidates: [] }])
    await act(async () => {
      result.current.startSearch({ query: 'q' })
      await Promise.resolve()
    })

    await waitFor(() => expect(result.current.jobStatus).toBe('running'))
    expect(result.current.candidates).toEqual([])
    expect(result.current.isPolling).toBe(true)
  })

  it('stops polling once the job reaches a terminal status', async () => {
    const { result } = setup([
      { query: 'q', status: 'running', candidates: [] },
      {
        query: 'q',
        status: 'completed',
        candidates: [candidate('1'), candidate('2', { fetch_status: 'failed' })],
      },
    ])
    await act(async () => {
      result.current.startSearch({ query: 'q' })
      await Promise.resolve()
    })

    await waitFor(() => expect(result.current.jobStatus).toBe('completed'))
    expect(result.current.candidates).toHaveLength(2)
    expect(result.current.isPolling).toBe(false)

    // Polling truly stops: no further GETs after the terminal status.
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(researchApi.candidates).toHaveBeenCalledTimes(2)
  })

  it('tracks the candidate selection', async () => {
    const { result } = setup([
      {
        query: 'q',
        status: 'completed',
        candidates: [candidate('1'), candidate('2', { fetch_status: 'failed' })],
      },
    ])
    await act(async () => {
      result.current.startSearch({ query: 'q' })
      await Promise.resolve()
    })
    await waitFor(() => expect(result.current.jobStatus).toBe('completed'))

    act(() => {
      result.current.toggleCandidate('research_candidate:1')
    })
    expect(result.current.selectedIds).toEqual(['research_candidate:1'])

    act(() => {
      result.current.toggleCandidate('research_candidate:1')
    })
    expect(result.current.selectedIds).toEqual([])

    act(() => {
      result.current.toggleMany(['research_candidate:1'])
    })
    expect(result.current.selectedIds).toEqual(['research_candidate:1'])
    act(() => {
      result.current.toggleMany(['research_candidate:1'])
    })
    expect(result.current.selectedIds).toEqual([])
  })

  it('imports the selection and invalidates the sources cache', async () => {
    const { result, invalidateSpy } = setup([
      {
        query: 'q',
        status: 'completed',
        candidates: [candidate('1'), candidate('2', { fetch_status: 'failed' })],
      },
    ])
    await act(async () => {
      result.current.startSearch({ query: 'q' })
      await Promise.resolve()
    })
    await waitFor(() => expect(result.current.jobStatus).toBe('completed'))

    act(() => {
      result.current.toggleMany(['research_candidate:1'])
    })
    await act(async () => {
      result.current.importCandidates({ candidate_ids: ['research_candidate:1'], embed: true })
      await Promise.resolve()
    })

    expect(researchApi.import).toHaveBeenCalledWith({
      notebook_id: 'notebook:1',
      candidate_ids: ['research_candidate:1'],
      embed: true,
    })
    await waitFor(() => expect(result.current.importJobId).toBe('command:2'))
    expect(result.current.selectedIds).toEqual([])
    // Sources are refreshed immediately (and again on the delayed timers).
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: QUERY_KEYS.sources('notebook:1'),
      refetchType: 'active',
    })
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: QUERY_KEYS.sourcesInfinite('notebook:1'),
      refetchType: 'active',
    })
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: QUERY_KEYS.sources(),
      refetchType: 'active',
    })
  })

  it('shows a destructive toast when the search fails', async () => {
    // An error without a message exercises the localized fallback in
    // getApiErrorMessage (unmapped messages surface the backend text).
    vi.mocked(researchApi.search).mockRejectedValue(new Error(''))
    const { result } = setup([{ query: 'q', status: 'completed', candidates: [] }])
    await act(async () => {
      result.current.startSearch({ query: 'q' })
      await Promise.resolve()
    })

    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'common.error',
          description: 'research.searchFailed',
          variant: 'destructive',
        })
      )
    )
  })
})
