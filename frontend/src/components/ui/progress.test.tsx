import { expect, it } from 'vitest'
import { render } from '@testing-library/react'
import { DirectionProvider } from '@radix-ui/react-direction'
import { Progress } from '@/components/ui/progress'

function indicatorTransform(dir: 'ltr' | 'rtl', props: { value?: number; max?: number }) {
  const { container, unmount } = render(<DirectionProvider dir={dir}><Progress {...props} /></DirectionProvider>)
  const transform = container.querySelector<HTMLElement>('[data-slot="progress-indicator"]')!.style.transform
  unmount()
  return transform
}

it('fills from the left in a left-to-right layout', () => {
  expect(indicatorTransform('ltr', { value: 30 })).toBe('translateX(-70%)')
})

it('fills from the right in a right-to-left layout', () => {
  expect(indicatorTransform('rtl', { value: 30 })).toBe('translateX(70%)')
})

it('measures the value against max and clamps it', () => {
  expect(indicatorTransform('rtl', { value: 5, max: 20 })).toBe('translateX(75%)')
  expect(indicatorTransform('ltr', { value: 150 })).toBe('translateX(-0%)')
  expect(indicatorTransform('rtl', { value: -5 })).toBe('translateX(100%)')
})
