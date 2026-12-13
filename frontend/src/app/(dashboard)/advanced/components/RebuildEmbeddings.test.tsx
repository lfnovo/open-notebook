import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

// Radix Select measures its trigger via ResizeObserver, which jsdom lacks.
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal('ResizeObserver', ResizeObserverStub)

vi.mock('@/lib/api/embedding', () => ({
  embeddingApi: {
    rebuildEmbeddings: vi.fn(),
    getRebuildStatus: vi.fn(),
  },
}))

import { embeddingApi } from '@/lib/api/embedding'
import { RebuildEmbeddings } from './RebuildEmbeddings'

// useTranslation is mocked globally in setup.ts (t returns the key string).

function renderPanel() {
  const queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={queryClient}>
      <RebuildEmbeddings />
    </QueryClientProvider>
  )
}

describe('RebuildEmbeddings status', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.mocked(embeddingApi.rebuildEmbeddings).mockReset()
    vi.mocked(embeddingApi.getRebuildStatus).mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('shows a rebuild still waiting in the queue (new) as queued', async () => {
    vi.mocked(embeddingApi.rebuildEmbeddings).mockResolvedValue({
      command_id: 'command:1',
      message: 'Rebuild started',
      estimated_items: 3,
    })
    // surreal-commands reports a job waiting in the queue as "new".
    vi.mocked(embeddingApi.getRebuildStatus).mockResolvedValue({
      command_id: 'command:1',
      status: 'new',
    })
    renderPanel()

    fireEvent.click(
      screen.getByRole('button', { name: 'advanced.rebuild.startBtn' })
    )
    await waitFor(() =>
      expect(embeddingApi.rebuildEmbeddings).toHaveBeenCalled()
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000)
    })
    await waitFor(() =>
      expect(embeddingApi.getRebuildStatus).toHaveBeenCalledWith('command:1')
    )

    expect(
      await screen.findByText('advanced.rebuild.queued')
    ).toBeInTheDocument()
    // The rebuild is in progress, so the start form is hidden.
    expect(
      screen.queryByRole('button', { name: 'advanced.rebuild.startBtn' })
    ).not.toBeInTheDocument()
  })
})
