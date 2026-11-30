import { render, screen, fireEvent } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ResearchCandidatePicker } from './ResearchCandidatePicker'
import type { ResearchCandidate } from '@/lib/types/api'

vi.mock('@/lib/hooks/use-translation', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

const candidate = (
  id: string,
  overrides: Partial<ResearchCandidate> = {}
): ResearchCandidate => ({
  id: `research_candidate:${id}`,
  url: `https://example.com/${id}`,
  title: `Result ${id}`,
  domain: 'example.com',
  excerpt: `Excerpt for ${id}`,
  already_imported: false,
  fetch_status: 'ok',
  ...overrides,
})

const candidates: ResearchCandidate[] = [
  candidate('1'),
  candidate('2'),
  candidate('3', { already_imported: true }),
  candidate('4', { fetch_status: 'failed' }),
  candidate('5', { fetch_status: 'empty' }),
]

const importableIds = ['research_candidate:1', 'research_candidate:2']

function renderPicker(selectedIds: string[] = [], isImporting = false, onToggle = vi.fn(), onToggleMany = vi.fn(), onImport = vi.fn()) {
  render(
    <ResearchCandidatePicker
      candidates={candidates}
      selectedIds={selectedIds}
      onToggle={onToggle}
      onToggleMany={onToggleMany}
      onImport={onImport}
      isImporting={isImporting}
    />
  )
  return { onToggle, onToggleMany, onImport }
}

describe('ResearchCandidatePicker', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('renders every candidate with its badges', () => {
    renderPicker()

    expect(screen.getByText('Result 1')).toBeInTheDocument()
    expect(screen.getByText('Result 2')).toBeInTheDocument()
    // Duplicate badge for an already-imported URL.
    expect(screen.getByText('research.duplicate')).toBeInTheDocument()
    // Failed fetch badge.
    expect(screen.getByText('research.failed')).toBeInTheDocument()
    // Empty-fetch badge.
    expect(screen.getByText('research.empty')).toBeInTheDocument()
    // Excerpt text is shown.
    expect(screen.getByText('Excerpt for 1')).toBeInTheDocument()
  })

  it('only allows importing fresh candidates with text', () => {
    renderPicker()

    const first = screen.getByRole('checkbox', { name: 'Result 1' })
    expect(first).toBeEnabled()
    const second = screen.getByRole('checkbox', { name: 'Result 2' })
    expect(second).toBeEnabled()

    expect(screen.getByRole('checkbox', { name: 'Result 3' })).toBeDisabled()
    expect(screen.getByRole('checkbox', { name: 'Result 4' })).toBeDisabled()
    expect(screen.getByRole('checkbox', { name: 'Result 5' })).toBeDisabled()
  })

  it('toggles a candidate selection', () => {
    const { onToggle } = renderPicker()

    fireEvent.click(screen.getByRole('checkbox', { name: 'Result 1' }))
    expect(onToggle).toHaveBeenCalledWith('research_candidate:1')
  })

  it('select-all only toggles the importable candidates', () => {
    const { onToggleMany } = renderPicker(['research_candidate:1'])

    const selectAll = screen.getByRole('checkbox', { name: 'research.selectAll' })
    // One of two importable candidates is selected: the select-all is
    // rendered in its indeterminate state.
    expect(selectAll).toHaveAttribute('data-state', 'indeterminate')

    fireEvent.click(selectAll)
    expect(onToggleMany).toHaveBeenCalledWith(importableIds)
  })

  it('updates the selection count from the given selection', () => {
    renderPicker(['research_candidate:1', 'research_candidate:2'])

    expect(screen.getByText('research.selectedCount')).toBeInTheDocument()
  })

  it('imports the current selection with the embed option', () => {
    const { onImport } = renderPicker(['research_candidate:1', 'research_candidate:4'])

    const importButton = screen.getByRole('button', { name: 'research.importSelected' })
    expect(importButton).toBeEnabled()
    fireEvent.click(importButton)

    // Only importable candidates are submitted, regardless of the raw
    // selection (the failed one is ignored).
    expect(onImport).toHaveBeenCalledWith({
      candidate_ids: ['research_candidate:1'],
      embed: true,
    })
  })

  it('can import without embedding', () => {
    const { onImport } = renderPicker(['research_candidate:1'])

    fireEvent.click(screen.getByRole('checkbox', { name: 'research.embedLabel' }))
    fireEvent.click(screen.getByRole('button', { name: 'research.importSelected' }))

    expect(onImport).toHaveBeenCalledWith({
      candidate_ids: ['research_candidate:1'],
      embed: false,
    })
  })

  it('disables the import button without a selection', () => {
    renderPicker()

    expect(screen.getByRole('button', { name: 'research.importSelected' })).toBeDisabled()
  })
})
