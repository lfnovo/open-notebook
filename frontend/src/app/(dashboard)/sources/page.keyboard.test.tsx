import { ReactNode } from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import SourcesPage from './page'
import { sourcesApi } from '@/lib/api/sources'

const push = vi.fn()

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push }),
  usePathname: () => '/sources',
  useSearchParams: () => new URLSearchParams(),
}))

// Stands in for the shell: a sidebar link next to the page
vi.mock('@/components/layout/AppShell', () => ({
  AppShell: ({ children }: { children: ReactNode }) => (
    <div>
      <a href="/podcasts">Podcasts</a>
      {children}
    </div>
  ),
}))

// Stands in for the New Source dialog: a multi-line URL box, a text input and a button
vi.mock('@/components/sources/AddSourceDialog', () => ({
  AddSourceDialog: () => (
    <div role="dialog">
      <textarea aria-label="urls" />
      <input aria-label="title" />
      <button>Next</button>
    </div>
  ),
}))

vi.mock('@/lib/api/sources', () => ({
  sourcesApi: { list: vi.fn(), delete: vi.fn() },
}))

const sources = [
  { id: 'source:a', title: 'First source', created: '2026-01-01T00:00:00Z', updated: '2026-01-01T00:00:00Z', insights_count: 0, embedded: false },
  { id: 'source:b', title: 'Second source', created: '2026-01-01T00:00:00Z', updated: '2026-01-01T00:00:00Z', insights_count: 0, embedded: false },
]

async function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <SourcesPage />
    </QueryClientProvider>
  )
  await screen.findByText('First source')
  return screen.getByRole('table')
}

// The highlight never moved if Enter on the list still opens the first source
function expectHighlightOnFirstRow(table: HTMLElement) {
  table.focus()
  fireEvent.keyDown(table, { key: 'Enter' })
  expect(push).toHaveBeenCalledWith('/sources/source:a')
}

describe('SourcesPage keyboard navigation', () => {
  beforeEach(() => {
    push.mockClear()
    vi.mocked(sourcesApi.list).mockResolvedValue(sources as never)
  })

  it('opens the highlighted source with ArrowDown and Enter on the list', async () => {
    const table = await renderPage()
    await waitFor(() => expect(table).toHaveFocus())

    expect(fireEvent.keyDown(table, { key: 'ArrowDown' })).toBe(false)
    expect(fireEvent.keyDown(table, { key: 'Enter' })).toBe(false)

    expect(push).toHaveBeenCalledWith('/sources/source:b')
  })

  it('still navigates when nothing has focus', async () => {
    const table = await renderPage()
    table.blur()

    fireEvent.keyDown(document.body, { key: 'ArrowDown' })
    fireEvent.keyDown(document.body, { key: 'Enter' })

    expect(push).toHaveBeenCalledWith('/sources/source:b')
  })

  it.each(['urls', 'title'])('leaves Enter and arrows alone in the dialog %s field', async (label) => {
    const table = await renderPage()
    const field = screen.getByLabelText(label)
    field.focus()

    // Not prevented: the textarea gets its new line, the cursor moves
    expect(fireEvent.keyDown(field, { key: 'ArrowDown' })).toBe(true)
    expect(fireEvent.keyDown(field, { key: 'ArrowUp' })).toBe(true)
    expect(fireEvent.keyDown(field, { key: 'Enter' })).toBe(true)
    expect(push).not.toHaveBeenCalled()

    expectHighlightOnFirstRow(table)
  })

  it.each([
    ['the sidebar link', () => screen.getByRole('link', { name: 'Podcasts' })],
    ['a sort header', () => screen.getByRole('button', { name: /common.title/ })],
    ['a button in the dialog', () => screen.getByRole('button', { name: 'Next' })],
  ])('leaves Enter and arrows on %s to that element', async (_name, getControl) => {
    const table = await renderPage()
    const control = getControl()
    control.focus()

    expect(fireEvent.keyDown(control, { key: 'ArrowDown' })).toBe(true)
    expect(fireEvent.keyDown(control, { key: 'Enter' })).toBe(true)
    expect(push).not.toHaveBeenCalled()

    expectHighlightOnFirstRow(table)
  })
})
