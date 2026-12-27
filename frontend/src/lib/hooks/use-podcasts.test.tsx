import { ReactNode } from 'react'
import { act, renderHook } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  useGeneratePodcast,
  usePodcastEpisodes,
  useRetryPodcastEpisode,
} from './use-podcasts'
import type { PodcastEpisode, PodcastGenerationRequest } from '@/lib/types/podcasts'

const api = vi.hoisted(() => ({
  listEpisodes: vi.fn(),
  getJobStatus: vi.fn(),
  generatePodcast: vi.fn(),
  retryEpisode: vi.fn(),
}))

vi.mock('@/lib/api/podcasts', () => ({ podcastsApi: api }))

vi.mock('@/lib/hooks/use-toast', () => ({
  useToast: () => ({ toast: vi.fn() }),
}))

const POLL_MS = 15_000

function episode(id: string, jobStatus: string): PodcastEpisode {
  return { id, name: 'Episode', job_status: jobStatus } as unknown as PodcastEpisode
}

// What the API would answer now. The worker creates the episode only once it
// runs the job, so a queued job has no episode.
let server: { job: string; episodes: PodcastEpisode[] }

function renderPodcasts() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )
  return renderHook(
    () => ({
      list: usePodcastEpisodes(),
      generate: useGeneratePodcast(),
      retry: useRetryPodcastEpisode(),
    }),
    { wrapper }
  )
}

type Podcasts = ReturnType<typeof renderPodcasts>['result']

const shown = (result: Podcasts) =>
  result.current.list.episodes.map(({ id, job_status }) => `${id} ${job_status}`)

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

async function generate(result: Podcasts) {
  act(() => result.current.generate.mutate({} as PodcastGenerationRequest))
  await wait(100)
}

async function expectNoMorePolling() {
  api.listEpisodes.mockClear()
  await wait(4 * POLL_MS)
  expect(api.listEpisodes).not.toHaveBeenCalled()
}

describe('podcast episode list polling', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    server = { job: 'new', episodes: [] }
    api.listEpisodes.mockImplementation(async () => server.episodes)
    api.getJobStatus.mockImplementation(async () => server.job)
    api.generatePodcast.mockResolvedValue({ job_id: 'command:1', episode_name: 'Episode' })
    api.retryEpisode.mockResolvedValue({ job_id: 'command:1', message: 'ok' })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('shows a generated episode once the worker creates it, then stops', async () => {
    const { result } = renderPodcasts()
    await wait(100)
    await generate(result)
    expect(shown(result)).toEqual([])

    // The job has started but has not created its episode yet.
    server = { job: 'running', episodes: [] }
    await wait(POLL_MS)
    server = { job: 'running', episodes: [episode('episode:1', 'running')] }
    await wait(POLL_MS)
    expect(shown(result)).toEqual(['episode:1 running'])

    server = { job: 'completed', episodes: [episode('episode:1', 'completed')] }
    await wait(POLL_MS)
    expect(shown(result)).toEqual(['episode:1 completed'])
    await expectNoMorePolling()
  })

  it('shows a retried episode once the worker creates it', async () => {
    server = { job: 'new', episodes: [episode('episode:1', 'failed')] }
    const { result } = renderPodcasts()
    await wait(100)

    // The retry endpoint deletes the failed episode when it queues the new job.
    server = { job: 'new', episodes: [] }
    act(() => result.current.retry.mutate('episode:1'))
    await wait(100)
    expect(shown(result)).toEqual([])

    server = { job: 'completed', episodes: [episode('episode:2', 'completed')] }
    await wait(POLL_MS)
    expect(shown(result)).toEqual(['episode:2 completed'])
  })

  it('keeps polling when a job status check fails', async () => {
    const { result } = renderPodcasts()
    await wait(100)
    api.getJobStatus.mockRejectedValueOnce(new Error('network'))
    await generate(result)

    server = { job: 'completed', episodes: [episode('episode:1', 'completed')] }
    await wait(POLL_MS)
    expect(shown(result)).toEqual(['episode:1 completed'])
  })

  it('stops following a job whose status check answers 404', async () => {
    const { result } = renderPodcasts()
    await wait(100)
    api.getJobStatus.mockRejectedValueOnce({
      isAxiosError: true,
      response: { status: 404 },
    })
    await generate(result)

    expect(api.getJobStatus).toHaveBeenCalledTimes(1)
    await expectNoMorePolling()
  })

  it('stops when the job fails before creating an episode', async () => {
    const { result } = renderPodcasts()
    await wait(100)
    await generate(result)

    server = { job: 'failed', episodes: [] }
    await wait(POLL_MS)
    await expectNoMorePolling()
  })

  it('keeps polling when the list cannot be read after the job finished', async () => {
    const { result } = renderPodcasts()
    await wait(100)
    await generate(result)

    server = { job: 'completed', episodes: [episode('episode:1', 'completed')] }
    api.listEpisodes.mockRejectedValueOnce(new Error('network'))
    await wait(POLL_MS)
    expect(shown(result)).toEqual([])

    await wait(POLL_MS)
    expect(shown(result)).toEqual(['episode:1 completed'])
    await expectNoMorePolling()
  })
})
