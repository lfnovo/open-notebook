import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { DirectionProvider } from '@radix-ui/react-direction'
import { FileText } from 'lucide-react'
import { CollapsibleColumn, createCollapseButton } from './CollapsibleColumn'

vi.mock('@/components/ui/tooltip', () => ({
  TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  TooltipContent: ({ children, side }: { children: React.ReactNode; side?: string }) => (
    <div data-testid="tooltip" data-side={side}>{children}</div>
  ),
}))

function renderCollapsed(dir: 'ltr' | 'rtl', label: string) {
  return render(
    <DirectionProvider dir={dir}>
      <CollapsibleColumn isCollapsed onToggle={vi.fn()} collapsedIcon={FileText} collapsedLabel={label}>
        <div />
      </CollapsibleColumn>
    </DirectionProvider>
  )
}

describe('CollapsibleColumn direction', () => {
  it.each([['ltr', 'right'], ['rtl', 'left']] as const)('opens the collapsed tooltip away from the edge in %s', (dir, side) => {
    renderCollapsed(dir, 'Sources')
    expect(screen.getByTestId('tooltip')).toHaveAttribute('data-side', side)
  })

  it('keeps Latin labels reading bottom-to-top in a left-to-right layout', () => {
    renderCollapsed('ltr', 'Sources')
    expect(screen.getByText('Sources').style.transform).toBe('rotate(180deg)')
  })

  it('does not rotate CJK labels', () => {
    renderCollapsed('ltr', '来源')
    expect(screen.getByText('来源').style.transform).toBe('none')
  })

  it('does not rotate labels in a right-to-left layout', () => {
    renderCollapsed('rtl', 'المصادر')
    expect(screen.getByText('المصادر').style.transform).toBe('none')
  })

  it('points the collapse chevron to the start side', () => {
    const ltr = render(<DirectionProvider dir="ltr">{createCollapseButton(vi.fn(), 'Sources')}</DirectionProvider>)
    expect(ltr.container.querySelector('.lucide-chevron-left')).not.toBeNull()
    ltr.unmount()

    const rtl = render(<DirectionProvider dir="rtl">{createCollapseButton(vi.fn(), 'Sources')}</DirectionProvider>)
    expect(rtl.container.querySelector('.lucide-chevron-right')).not.toBeNull()
  })
})
