import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { DirectionProvider } from '@radix-ui/react-direction'
import { useThemeStore } from '@/lib/stores/theme-store'
import { MarkdownEditor } from './markdown-editor'

// The real editor turns its `direction` prop into the w-md-editor-rtl pane
// layout; here we only check that the prop follows the direction context.
vi.mock('next/dynamic', () => ({
  default: () =>
    function MockMarkdownEditor(props: { direction?: string }) {
      return <div data-testid="md-editor" data-direction={props.direction} />
    },
}))

afterEach(cleanup)

it('passes the direction context to the editor and follows it without remounting', () => {
  useThemeStore.getState().setHasHydrated(true)
  const { rerender } = render(
    <DirectionProvider dir="rtl">
      <MarkdownEditor value="العربية — English" />
    </DirectionProvider>
  )
  const editor = screen.getByTestId('md-editor')
  expect(editor).toHaveAttribute('data-direction', 'rtl')

  rerender(
    <DirectionProvider dir="ltr">
      <MarkdownEditor value="العربية — English" />
    </DirectionProvider>
  )
  expect(screen.getByTestId('md-editor')).toBe(editor)
  expect(editor).toHaveAttribute('data-direction', 'ltr')
})
