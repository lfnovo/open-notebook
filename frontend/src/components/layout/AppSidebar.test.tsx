/* eslint-disable @typescript-eslint/no-explicit-any */
import { render, screen, fireEvent } from '@testing-library/react'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { usePathname } from 'next/navigation'
import { AppSidebar } from './AppSidebar'
import { DirectionProvider } from '@radix-ui/react-direction'
import { useSidebarStore } from '@/lib/stores/sidebar-store'

// Mock Tooltip components to avoid Radix UI async issues in tests
vi.mock('@/components/ui/tooltip', () => ({
  TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  TooltipContent: ({ children, side }: { children: React.ReactNode; side?: string }) => (
    <div data-testid="tooltip" data-side={side}>{children}</div>
  ),
}))

// Render the Create menu inline so its placement props can be read.
vi.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  DropdownMenuTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  DropdownMenuContent: ({ children, side, align }: { children: React.ReactNode; side?: string; align?: string }) => (
    <div data-testid="menu" data-side={side} data-align={align}>{children}</div>
  ),
  DropdownMenuItem: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}))

describe('AppSidebar', () => {
  afterEach(() => {
    vi.mocked(usePathname).mockReturnValue('')
  })

  it('highlights only Models (not Settings) on the Models page', () => {
    vi.mocked(usePathname).mockReturnValue('/settings/models')

    const { container } = render(<AppSidebar />)

    const modelsButton = container.querySelector('a[href="/settings/models"] button')
    const settingsButton = container.querySelector('a[href="/settings"] button')

    expect(modelsButton?.className).toContain('font-semibold')
    expect(settingsButton?.className).toContain('font-medium')
    expect(settingsButton?.className).not.toContain('font-semibold')
  })

  it('renders correctly when expanded', () => {
    render(<AppSidebar />)

    // With mocked t() returning keys, check for translation key strings
    expect(screen.getByText('common.appName')).toBeDefined()
    expect(screen.getByText('navigation.sources')).toBeDefined()
    expect(screen.getByText('navigation.notebooks')).toBeDefined()
  })

  it('uses consistent spacing for expanded footer actions', () => {
    render(<AppSidebar />)

    const themeButton = screen.getByText('common.theme').closest('button')
    const languageButton = screen.getByText('common.language').closest('button')
    const signOutButton = screen.getByRole('button', { name: 'common.signOut' })

    expect(themeButton?.className.split(/\s+/)).toContain('px-3')

    for (const button of [themeButton, languageButton, signOutButton]) {
      expect(button?.className.split(/\s+/)).toContain('gap-2')
    }

    expect(themeButton?.querySelector(':scope > span.relative.size-4')).not.toBeNull()
    expect(signOutButton.className.split(/\s+/)).not.toContain('gap-3')
  })

  it('toggles collapse state when clicking handle', () => {
    const toggleCollapse = vi.fn()
    vi.mocked(useSidebarStore).mockReturnValue({
      isCollapsed: false,
      toggleCollapse,
    } as any)

    render(<AppSidebar />)

    fireEvent.click(screen.getByTestId('sidebar-toggle'))

    expect(toggleCollapse).toHaveBeenCalled()
  })

  it('shows collapsed view when isCollapsed is true', () => {
    vi.mocked(useSidebarStore).mockReturnValue({
      isCollapsed: true,
      toggleCollapse: vi.fn(),
    } as any)

    render(<AppSidebar />)

    // In collapsed mode, app name shouldn't be visible (as text)
    expect(screen.queryByText('common.appName')).toBeNull()
  })

  describe('direction', () => {
    const renderIn = (dir: 'ltr' | 'rtl', isCollapsed: boolean) => {
      vi.mocked(useSidebarStore).mockReturnValue({ isCollapsed, toggleCollapse: vi.fn() } as any)
      return render(<DirectionProvider dir={dir}><AppSidebar /></DirectionProvider>)
    }

    // The Create menu is the first dropdown in the sidebar; the theme and
    // language toggles in the footer render their own.
    const createMenu = () => screen.getAllByTestId('menu')[0]

    it('points the collapse chevron to the start side', () => {
      const ltr = renderIn('ltr', false)
      expect(screen.getByTestId('sidebar-toggle').querySelector('.lucide-chevron-left')).not.toBeNull()
      ltr.unmount()

      renderIn('rtl', false)
      expect(screen.getByTestId('sidebar-toggle').querySelector('.lucide-chevron-right')).not.toBeNull()
    })

    it.each([['ltr', 'right'], ['rtl', 'left']] as const)(
      'opens collapsed tooltips and the Create menu away from the sidebar in %s',
      (dir, side) => {
        renderIn(dir, true)
        const tooltips = screen.getAllByTestId('tooltip')
        expect(tooltips.length).toBeGreaterThan(3)
        for (const tooltip of tooltips) expect(tooltip).toHaveAttribute('data-side', side)
        expect(createMenu()).toHaveAttribute('data-side', side)
        // On a left/right side, align is the vertical axis: the same in both directions.
        expect(createMenu()).toHaveAttribute('data-align', 'end')
      },
    )

    it.each(['ltr', 'rtl'] as const)('opens the expanded Create menu below, aligned to the start, in %s', (dir) => {
      renderIn(dir, false)
      expect(createMenu()).toHaveAttribute('data-side', 'bottom')
      expect(createMenu()).toHaveAttribute('data-align', 'start')
    })
  })
})
