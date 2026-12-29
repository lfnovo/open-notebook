import { ReactNode } from 'react'
import { fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import SourcesPage from './page'
import { useNotebooks } from '@/lib/hooks/use-notebooks'

const sourcesApi = vi.hoisted(() => ({ list: vi.fn(), delete: vi.fn() }))
const notebooksApi = vi.hoisted(() => ({ list: vi.fn() }))

vi.mock('@/lib/api/sources', () => ({ sourcesApi }))
vi.mock('@/lib/api/notebooks', () => ({ notebooksApi }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => '/sources',
}))
vi.mock('@/components/layout/AppShell', () => ({
  AppShell: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}))
vi.mock('@/components/sources/AddSourceDialog', () => ({ AddSourceDialog: () => null }))

describe('Sources page delete', () => {
  it('refreshes the notebook counts after deleting a source', async () => {
    let sourceCount = 1
    notebooksApi.list.mockImplementation(async () => [
      { id: 'notebook:garden', name: 'Garden planning', source_count: sourceCount, note_count: 0 },
    ])
    sourcesApi.list.mockResolvedValue([
      { id: 'source:soil', title: 'Soil basics', asset: null, embedded: true, embedded_chunks: 0, insights_count: 0, created: '2026-12-22T09:00:00Z', updated: '2026-12-22T09:00:00Z' },
    ])
    sourcesApi.delete.mockImplementation(async () => { sourceCount = 0 })

    // Same staleTime as the app's query client, so a cached list is reused on mount.
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: 5 * 60 * 1000 } },
    })
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    )

    // The notebooks list was opened earlier.
    const list = renderHook(() => useNotebooks(false), { wrapper })
    await waitFor(() => expect(list.result.current.data?.[0].source_count).toBe(1))
    list.unmount()

    render(<SourcesPage />, { wrapper })
    const row = (await screen.findByText('Soil basics')).closest('tr')!
    fireEvent.click(within(row).getByRole('button'))
    fireEvent.click(await screen.findByRole('button', { name: /delete/i }))
    await waitFor(() => expect(sourcesApi.delete).toHaveBeenCalledWith('source:soil'))

    const back = renderHook(() => useNotebooks(false), { wrapper })
    await waitFor(() => expect(back.result.current.data?.[0].source_count).toBe(0))
  })

  it('marks cached notebook source lists out of date after deleting a source', async () => {
    notebooksApi.list.mockResolvedValue([])
    sourcesApi.list.mockResolvedValue([
      { id: 'source:soil', title: 'Soil basics', asset: null, embedded: true, embedded_chunks: 0, insights_count: 0, created: '2026-12-22T09:00:00Z', updated: '2026-12-22T09:00:00Z' },
    ])
    sourcesApi.delete.mockResolvedValue(undefined)

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: 5 * 60 * 1000 } },
    })
    // The notebook page was opened earlier and cached its source list.
    const notebookSources = ['sources', 'infinite', 'notebook:garden']
    queryClient.setQueryData(notebookSources, { pages: [{ sources: [{ id: 'source:soil' }] }], pageParams: [0] })

    render(
      <QueryClientProvider client={queryClient}><SourcesPage /></QueryClientProvider>
    )
    const row = (await screen.findByText('Soil basics')).closest('tr')!
    fireEvent.click(within(row).getByRole('button'))
    fireEvent.click(await screen.findByRole('button', { name: /delete/i }))
    await waitFor(() => expect(sourcesApi.delete).toHaveBeenCalledWith('source:soil'))

    await waitFor(() => expect(queryClient.getQueryState(notebookSources)?.isInvalidated).toBe(true))
  })
})
