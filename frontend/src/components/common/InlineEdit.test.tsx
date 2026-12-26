import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { InlineEdit } from './InlineEdit'

// useTranslation is mocked globally in setup.ts (t returns the key string)

function startEditing(value = 'Old title') {
  const onSave = vi.fn()
  render(<InlineEdit value={value} onSave={onSave} />)
  fireEvent.click(screen.getByRole('button', { name: value }))
  const input = screen.getByRole('textbox')
  return { onSave, input }
}

describe('InlineEdit', () => {
  it('saves the trimmed value on Enter', async () => {
    const { onSave, input } = startEditing()

    fireEvent.change(input, { target: { value: '  New title  ' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    await waitFor(() => expect(onSave).toHaveBeenCalledWith('New title'))
  })

  it('does not save on the Enter that confirms an IME conversion', () => {
    const { onSave, input } = startEditing()

    fireEvent.change(input, { target: { value: '日本語' } })
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })

    expect(onSave).not.toHaveBeenCalled()
    expect(screen.getByRole('textbox')).toHaveValue('日本語')
  })

  it('does not save on an Enter keydown with keyCode 229 (Safari IME)', () => {
    const { onSave, input } = startEditing()

    fireEvent.change(input, { target: { value: '日本語' } })
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 })

    expect(onSave).not.toHaveBeenCalled()
    expect(screen.getByRole('textbox')).toHaveValue('日本語')
  })

  it('keeps editing when Escape only cancels an IME conversion', () => {
    const { input } = startEditing()

    fireEvent.change(input, { target: { value: 'にほんご' } })
    fireEvent.keyDown(input, { key: 'Escape', isComposing: true })

    expect(screen.getByRole('textbox')).toHaveValue('にほんご')
  })

  it('still cancels the edit on a plain Escape', () => {
    const { onSave, input } = startEditing()

    fireEvent.change(input, { target: { value: 'Changed' } })
    fireEvent.keyDown(input, { key: 'Escape' })

    expect(onSave).not.toHaveBeenCalled()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Old title' })).toBeInTheDocument()
  })
})
