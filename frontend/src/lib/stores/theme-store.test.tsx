import { act, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { MarkdownRenderer } from '@/components/ui/markdown-renderer'

import { useThemeStore } from './theme-store'

describe('useTheme when the system switches between light and dark', () => {
  let systemIsDark = false
  const listeners = new Set<() => void>()

  function switchSystemTheme(isDark: boolean) {
    systemIsDark = isDark
    act(() => listeners.forEach((listener) => listener()))
  }

  beforeEach(() => {
    systemIsDark = false
    vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
      matches: systemIsDark,
      media: query,
      addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
    }) as unknown as MediaQueryList)
    useThemeStore.setState({ theme: 'system' })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    localStorage.clear()
  })

  it('redraws code blocks', () => {
    const { container } = render(<MarkdownRenderer>{'```python\nx = 1\n```'}</MarkdownRenderer>)
    const background = () => container.querySelector<HTMLElement>('.border-border')!.style.background
    const light = background()

    switchSystemTheme(true)
    expect(background()).not.toBe(light)

    switchSystemTheme(false)
    expect(background()).toBe(light)
  })

  it('keeps a theme that another tab has saved', () => {
    render(<MarkdownRenderer>text</MarkdownRenderer>)
    const saved = JSON.stringify({ state: { theme: 'dark' }, version: 0 })
    localStorage.setItem('theme-storage', saved)

    switchSystemTheme(true)
    expect(localStorage.getItem('theme-storage')).toBe(saved)
  })
})
