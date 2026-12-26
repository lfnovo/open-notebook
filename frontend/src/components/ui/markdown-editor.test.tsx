import { afterEach, describe, it, expect, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import MarkdownPreview from '@uiw/react-markdown-preview'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { useThemeStore } from '@/lib/stores/theme-store'
import { MarkdownEditor, PREVIEW_OPTIONS, createPreviewOptions } from './markdown-editor'

vi.mock('next/dynamic', () => ({
  default: () =>
    function MockMarkdownEditor(props: { 'data-color-mode'?: string }) {
      return <div data-testid="md-editor" data-color-mode={props['data-color-mode']} />
    },
}))

// MarkdownEditor's live preview renders through @uiw/react-markdown-preview,
// which parses raw HTML in the markdown source into real elements (its `raw`
// default). Notes can hold AI-generated content that echoes an indirect
// prompt injection, so anything rendered here must not let that raw HTML
// become a live <iframe>/<script>/<style>/javascript: URL - while still
// preserving math, syntax highlighting, and GFM, which are real features.
// These tests exercise the actual PREVIEW_OPTIONS MarkdownEditor uses, via
// the same underlying preview component, rather than a hand-rolled pipeline.
function renderPreview(source: string) {
  return render(
    <MarkdownPreview
      source={source}
      remarkPlugins={PREVIEW_OPTIONS.remarkPlugins}
      rehypePlugins={PREVIEW_OPTIONS.rehypePlugins}
    />
  )
}

describe('MarkdownEditor theme', () => {
  const themeStorage = useThemeStore.persist.getOptions().storage

  afterEach(() => {
    useThemeStore.persist.setOptions({ storage: themeStorage })
    useThemeStore.getState().setTheme('system')
    useThemeStore.getState().setHasHydrated(true)
  })

  it('follows theme changes without remounting', () => {
    useThemeStore.getState().setHasHydrated(true)
    act(() => useThemeStore.getState().setTheme('light'))
    render(<MarkdownEditor />)
    const editor = screen.getByTestId('md-editor')
    expect(editor).toHaveAttribute('data-color-mode', 'light')

    act(() => useThemeStore.getState().setTheme('dark'))
    expect(screen.getByTestId('md-editor')).toBe(editor)
    expect(editor).toHaveAttribute('data-color-mode', 'dark')
  })

  it('waits for persisted theme hydration before rendering', () => {
    act(() => {
      useThemeStore.getState().setTheme('dark')
      useThemeStore.getState().setHasHydrated(false)
    })
    render(<MarkdownEditor />)
    expect(screen.queryByTestId('md-editor')).toBeNull()

    act(() => useThemeStore.getState().setHasHydrated(true))
    expect(screen.getByTestId('md-editor')).toHaveAttribute('data-color-mode', 'dark')
  })

  it('renders after persisted theme hydration fails', async () => {
    useThemeStore.persist.setOptions({
      storage: {
        getItem: () => {
          throw new Error('malformed theme storage')
        },
        setItem: () => undefined,
        removeItem: () => undefined,
      },
    })
    act(() => useThemeStore.getState().setHasHydrated(false))
    render(<MarkdownEditor />)
    expect(screen.queryByTestId('md-editor')).toBeNull()

    await act(async () => {
      await useThemeStore.persist.rehydrate()
    })
    expect(screen.getByTestId('md-editor')).toHaveAttribute(
      'data-color-mode',
      useThemeStore.getState().getEffectiveTheme()
    )
  })
})

describe('MarkdownEditor preview sanitization', () => {
  it('restores top-level list markers without overriding nested and task lists', () => {
    const appCss = readFileSync(join(process.cwd(), 'src/app/globals.css'), 'utf8')
    const previewCss = readFileSync(
      join(process.cwd(), 'node_modules/@uiw/react-markdown-preview/markdown.css'),
      'utf8'
    )
    const markerRules = ['ul', 'ol'].map((tag) => {
      const selector = `.w-md-editor-preview :where(.wmde-markdown ${tag})`
      const escapedSelector = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const match = appCss.match(new RegExp(`${escapedSelector}\\s*\\{[^}]+\\}`))
      expect(match, `missing marker rule for ${tag}`).not.toBeNull()
      return match![0]
    })
    expect(previewCss).toMatch(
      /\.wmde-markdown ol ol,\s*\.wmde-markdown ul ol\s*\{[^}]*list-style-type:\s*lower-roman/
    )
    const style = document.createElement('style')
    style.textContent = `ol, ul, menu { list-style: none; }\n${previewCss}\n${markerRules.join('\n')}`
    document.head.appendChild(style)

    try {
      const { container } = render(
        <div className="w-md-editor-preview">
          <MarkdownPreview
            source={'- Bullet\n  1. Nested ordered\n\n1. Ordered\n\n- [x] Task'}
            remarkPlugins={PREVIEW_OPTIONS.remarkPlugins}
            rehypePlugins={PREVIEW_OPTIONS.rehypePlugins}
          />
        </div>
      )
      const markdown = container.querySelector('.wmde-markdown')!
      const topLevelUl = markdown.querySelector(':scope > ul:not(.contains-task-list)')!
      const topLevelOl = markdown.querySelector(':scope > ol')!
      const taskItem = markdown.querySelector('li.task-list-item')!

      expect(getComputedStyle(topLevelUl).listStyleType).toBe('disc')
      expect(getComputedStyle(topLevelOl).listStyleType).toBe('decimal')
      expect(getComputedStyle(taskItem).listStyleType).toBe('none')
    } finally {
      style.remove()
    }
  })

  it('strips a raw <iframe> to a live, embeddable element', () => {
    const { container } = renderPreview('before <iframe src="https://evil.example"></iframe> after')
    expect(container.querySelector('iframe')).toBeNull()
    expect(container.innerHTML).not.toContain('evil.example')
  })

  it('strips raw <script> content', () => {
    const { container } = renderPreview('before <script>window.__pwned = true</script> after')
    expect(container.innerHTML).not.toContain('__pwned')
  })

  it('strips a raw <style> element (CSS-based UI redress)', () => {
    // The style tag itself must not survive as a live element - its text
    // content becoming inert prose (rather than a stylesheet) is fine.
    const { container } = renderPreview('before <style>body{display:none}</style> after')
    expect(container.querySelector('style')).toBeNull()
  })

  it('strips javascript: URLs from links', () => {
    const { container } = renderPreview('[click me](javascript:alert(1))')
    const link = container.querySelector('a')
    expect(link?.getAttribute('href') ?? '').not.toContain('javascript:')
  })

  it('does not execute inline event-handler attributes on parsed raw elements', () => {
    const { container } = renderPreview('<img src="x" onerror="window.__pwned = true">')
    expect(container.innerHTML).not.toContain('onerror')
  })

  it('still renders KaTeX math with its classes and MathML intact', () => {
    const { container } = renderPreview('Inline math $x^2 + y^2 = z^2$')
    expect(container.querySelector('.katex')).not.toBeNull()
    expect(container.querySelector('.katex-mathml math')).not.toBeNull()
  })

  describe('KATEX_OPTIONS unknownSymbol suppression', () => {
    // KaTeX's default strict mode warns on every Unicode character outside
    // its symbol table. AI-generated content routinely has one inside a
    // legitimate single-dollar math span (this project's prompts steer
    // models to emit inline math as $...$) - e.g. an en-dash in a price
    // range. That specific warning is intentionally suppressed; every other
    // strict warning is not, so a future edit that widens the ignore list
    // (or removes it) shows up here instead of silently regressing.
    afterEach(() => {
      vi.restoreAllMocks()
    })

    it('does not warn on the em/en-dash-in-price-range pattern that motivated this fix', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      renderPreview('Price range: $5 – $10')
      const unknownSymbolWarnings = warn.mock.calls.filter(([msg]) =>
        typeof msg === 'string' && msg.includes('[unknownSymbol]')
      )
      expect(unknownSymbolWarnings).toHaveLength(0)
    })

    it('still warns on a different strict violation (comment with no terminating newline)', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      renderPreview('Still checked: $x^2 %comment$')
      const commentWarnings = warn.mock.calls.filter(([msg]) =>
        typeof msg === 'string' && msg.includes('[commentAtEnd]')
      )
      expect(commentWarnings.length).toBeGreaterThan(0)
    })
  })

  it('still syntax-highlights fenced code blocks', () => {
    const { container } = renderPreview('```python\ndef hello():\n    return 42\n```')
    expect(container.querySelectorAll('span[class*="token"]').length).toBeGreaterThan(0)
  })

  it('still renders the code-block copy button the library injects', () => {
    // The preview library's rehypeRewrite injects div.copied[data-code] with
    // two octicon SVGs before user plugins run; the sanitize schema must let
    // exactly that markup through or the copy feature dies silently.
    const { container } = renderPreview('```js\nconst a = 1;\n```')
    const button = container.querySelector('pre div.copied')
    expect(button).not.toBeNull()
    expect(button?.getAttribute('data-code')).toContain('const a = 1;')
    expect(button?.querySelector('svg.octicon-copy')).not.toBeNull()
    expect(button?.querySelector('svg.octicon-check')).not.toBeNull()
  })

  it('still renders GFM tables, task lists, and safe links', () => {
    const { container } = renderPreview(
      '| a | b |\n|---|---|\n| 1 | 2 |\n\n- [x] done\n- [ ] todo\n\n[a link](https://example.com)'
    )
    expect(container.querySelector('table')).not.toBeNull()
    expect(container.querySelectorAll('input[type="checkbox"]').length).toBe(2)
    expect(container.querySelector('a')?.getAttribute('href')).toBe('https://example.com')
  })

  it('bolds CJK text when ** sits between punctuation and a CJK letter', () => {
    const { container } = renderPreview('**요일(일)**입니다 **注意：**请先备份数据。')
    expect([...container.querySelectorAll('strong')].map((node) => node.textContent)).toEqual([
      '요일(일)',
      '注意：',
    ])
  })
})

describe('MarkdownEditor preview citations', () => {
  // The maintainer's condition for the remark-plugin route: the links the
  // plugin generates must survive rehypeSanitize. This renders through the
  // real preview pipeline (`PREVIEW_OPTIONS`, sanitize included) and reads the
  // href out of the DOM, so a schema change that drops relative links fails
  // here instead of silently rendering inert text.
  it('keeps the generated #ref- link through rehype-sanitize', () => {
    const { container } = renderPreview('Taken from [source:abc123].')

    const link = container.querySelector('a')
    expect(link?.getAttribute('href')).toBe('#ref-source-abc123')
    expect(link?.textContent).toBe('[source]')
  })

  it('turns a sanitized citation into a clickable target with a handler', () => {
    const onReferenceClick = vi.fn()
    const options = createPreviewOptions(onReferenceClick)
    const { container } = render(
      <MarkdownPreview
        source={'Taken from [source:abc123] and [source_insight:q1].'}
        remarkPlugins={options.remarkPlugins}
        rehypePlugins={options.rehypePlugins}
        components={options.components}
      />
    )

    const buttons = [...container.querySelectorAll('button')]
    expect(buttons.map((button) => button.textContent)).toEqual(['[source]', '[insight]'])

    fireEvent.click(buttons[1])
    expect(onReferenceClick).toHaveBeenCalledWith('source_insight', 'q1')
  })

  it('renders a citation as an inert marker when the editor has no handler', () => {
    const options = createPreviewOptions()
    const { container } = render(
      <MarkdownPreview
        source={'Taken from [source:abc123].'}
        remarkPlugins={options.remarkPlugins}
        rehypePlugins={options.rehypePlugins}
        components={options.components}
      />
    )

    expect(container.querySelector('a')).toBeNull()
    expect(container.textContent).toContain('[source]')
  })

  it('leaves prose that looks like a marker verbatim in the note preview', () => {
    const { container } = renderPreview(
      'Read more at source:Wikipedia and note:important, taken from [source:abc123].'
    )

    expect(container.textContent).toContain('source:Wikipedia')
    expect(container.textContent).toContain('note:important')
    expect(container.querySelector('a')?.getAttribute('href')).toBe('#ref-source-abc123')
  })

  it('does not link citation markers inside a code block', () => {
    const { container } = renderPreview('```\n[source:abc123]\n```')
    expect(container.querySelector('a')).toBeNull()
  })

  it('still strips a javascript: URL from a citation-shaped link', () => {
    const { container } = renderPreview('[source:abc](javascript:alert(1))')
    const link = container.querySelector('a')
    expect(link).not.toBeNull()
    expect(link?.getAttribute('href') ?? '').not.toContain('javascript:')
  })
})
