import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { ResearchSearchBox } from './ResearchSearchBox'

/**
 * The research dialog's search submission: the form (role="search") holds a
 * text input and a single type="submit" button wired to onSubmit. jsdom does
 * not translate a button click into a native form submission, so the submit
 * event itself is triggered with fireEvent.submit; the real browser path was
 * verified end-to-end against a live dev server (POST /api/research/search).
 */
describe('ResearchSearchBox', () => {
  it('renders a submit button inside the search form', () => {
    render(<ResearchSearchBox onSubmit={vi.fn()} />)

    const form = screen.getByRole('search')
    const button = screen.getByRole('button', { name: 'research.search' })

    expect(form).toContainElement(button)
    expect(button).toHaveAttribute('type', 'submit')
    expect(button).toBeDisabled() // empty query
  })

  it('enables the button once the query has content and submits the trimmed value', () => {
    const onSubmit = vi.fn()
    render(<ResearchSearchBox onSubmit={onSubmit} />)

    const input = screen.getByLabelText('research.queryLabel')
    fireEvent.change(input, { target: { value: '  deep research topic  ' } })

    const button = screen.getByRole('button', { name: 'research.search' })
    expect(button).toBeEnabled()

    fireEvent.submit(screen.getByRole('search'))

    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit).toHaveBeenCalledWith('deep research topic')
  })

  it('does not submit when the query is only whitespace', () => {
    const onSubmit = vi.fn()
    render(<ResearchSearchBox onSubmit={onSubmit} />)

    const input = screen.getByLabelText('research.queryLabel')
    fireEvent.change(input, { target: { value: '   ' } })

    expect(screen.getByRole('button', { name: 'research.search' })).toBeDisabled()
    fireEvent.submit(screen.getByRole('search'))

    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('does not submit while the box is disabled', () => {
    const onSubmit = vi.fn()
    render(<ResearchSearchBox onSubmit={onSubmit} disabled />)

    const input = screen.getByLabelText('research.queryLabel')
    fireEvent.change(input, { target: { value: 'blocked topic' } })

    expect(screen.getByRole('button', { name: 'research.search' })).toBeDisabled()
    fireEvent.submit(screen.getByRole('search'))

    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('does not submit while a search is already in flight', () => {
    const onSubmit = vi.fn()
    render(<ResearchSearchBox onSubmit={onSubmit} isSubmitting />)

    const button = screen.getByRole('button', { name: 'research.search' })
    expect(button).toBeDisabled()
    // In-flight state: the visible label flips while the accessible name
    // stays pinned by aria-label, and the spinner takes its place.
    expect(button.textContent).toContain('research.searching')
    expect(button.querySelector('svg')).toBeInTheDocument()

    const input = screen.getByLabelText('research.queryLabel')
    fireEvent.change(input, { target: { value: 'in flight topic' } })
    fireEvent.submit(screen.getByRole('search'))

    expect(onSubmit).not.toHaveBeenCalled()
  })
})
