import { expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { DirectionProvider } from '@radix-ui/react-direction'
import { Toaster } from '@/components/ui/sonner'

vi.mock('sonner', () => ({
  Toaster: ({ dir }: { dir?: string }) => <div data-testid="toaster" dir={dir} />,
}))

it('passes the direction context to the toaster and follows it', () => {
  const { rerender } = render(<DirectionProvider dir="rtl"><Toaster /></DirectionProvider>)
  expect(screen.getByTestId('toaster')).toHaveAttribute('dir', 'rtl')

  rerender(<DirectionProvider dir="ltr"><Toaster /></DirectionProvider>)
  expect(screen.getByTestId('toaster')).toHaveAttribute('dir', 'ltr')
})
