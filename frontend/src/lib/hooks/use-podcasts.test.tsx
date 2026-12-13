import { ReactNode } from 'react'
import { renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { usePodcastEpisodes } from './use-podcasts'
import { podcastsApi } from '@/lib/api/podcasts'
import { QUERY_KEYS } from '@/lib/api/query-client'
import type { PodcastEpisode } from '@/lib/types/podcasts'

vi.mock('@/lib/api/podcasts', () => ({
  podcastsApi: { listEpisodes: vi.fn() },
}))

vi.mock('@/lib/hooks/use-toast', () => ({
  useToast: () => ({ toast: vi.fn() }),
}))

vi.mock('@/lib/hooks/use-translation', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

function episode(jobStatus: string): PodcastEpisode {
  return {
    id: 'episode:1',
    name: 'Episode',
    job_status: jobStatus,
  } as unknown as PodcastEpisode
}

// The list polls only while an episode is active: read the hook's flag and the
// interval its query would use next.
async function pollingFor(jobStatus: string) {
  vi.mocked(podcastsApi.listEpisodes).mockResolvedValue([episode(jobStatus)])
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )
  const { result, unmount } = renderHook(() => usePodcastEpisodes(), { wrapper })
  await waitFor(() => expect(result.current.episodes).toHaveLength(1))
  const query = queryClient.getQueryCache().find({ queryKey: QUERY_KEYS.podcastEpisodes })
  // The observer's options, refetchInterval included, are the ones the query was built with.
  const { refetchInterval } = (query?.options ?? {}) as {
    refetchInterval?: number | false | ((current: unknown) => number | false | undefined)
  }
  const interval =
    typeof refetchInterval === 'function' ? refetchInterval(query) : refetchInterval
  const active = result.current.hasActiveEpisodes
  unmount()
  queryClient.clear()
  return { active, interval }
}

describe('usePodcastEpisodes auto-refresh', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  // surreal-commands reports a job still waiting in the queue as "new"; the
  // list fetched right after Generate sees that status.
  it('keeps polling while an episode job is still queued (new)', async () => {
    expect(await pollingFor('new')).toEqual({ active: true, interval: 15_000 })
  })

  it('keeps polling while an episode job is running', async () => {
    expect(await pollingFor('running')).toEqual({ active: true, interval: 15_000 })
  })

  it('stops polling once every episode is completed', async () => {
    expect(await pollingFor('completed')).toEqual({ active: false, interval: false })
  })
})
