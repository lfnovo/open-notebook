import { afterEach, describe, expect, it, vi } from 'vitest'

describe('theme store during server rendering', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    vi.resetModules()
  })

  // Node 25+ defines a `localStorage` global on the server whose value is
  // `undefined`; older versions have no such global.
  it('treats storage as unavailable when there is no window', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.stubGlobal('window', undefined)
    vi.stubGlobal('localStorage', undefined)
    vi.resetModules()
    const { useThemeStore } = await import('./theme-store')

    expect(() => useThemeStore.getState().setTheme('dark')).not.toThrow()
    expect(useThemeStore.getState().hasHydrated).toBe(true)
    // zustand's own notice that it is running without persistence
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('storage is currently unavailable'))
  })
})
