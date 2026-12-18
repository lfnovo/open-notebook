'use client'

import dynamic from 'next/dynamic'
import { forwardRef, useMemo } from 'react'
import { useDirection } from '@radix-ui/react-direction'
import remarkCjkFriendly from 'remark-cjk-friendly'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize'
import type { PluggableList } from 'unified'

import { useTheme } from '@/lib/stores/theme-store'
import { KATEX_OPTIONS } from '@/lib/utils/katex-options'
import { remarkCitations } from '@/lib/utils/remark-citations'
import { createCompactReferenceLinkComponent, type ReferenceType } from '@/lib/utils/source-references'

const MDEditor = dynamic(
  () => import('@uiw/react-md-editor').then((mod) => mod.default),
  { ssr: false }
)

// Render `$...$` / `$$...$$` math in the live preview. @uiw/react-md-editor
// concatenates these with its defaults (gfm, prism, raw), so syntax
// highlighting and GFM are preserved. KaTeX CSS is loaded globally in
// app/layout.tsx.
//
// The library's own `raw` default lets literal HTML in the markdown source
// (e.g. pasted content, or an AI-generated note echoing an indirect prompt
// injection) render as live elements - notably a real <iframe>, not just
// inert text. rehypeSanitize (default schema) strips that down to safe
// HTML. It must run *before* rehypeKatex: katex's own generated markup
// (katex-html spans, MathML) isn't in the default sanitize schema and gets
// stripped if sanitize runs after it - order here is load-bearing, verified
// against the actual rendered output for math/code/GFM before changing it.
// The library's rehypeRewrite injects a copy button into code blocks
// (div.copied[data-code] + two octicon SVGs) *before* user plugins run, so
// the default schema strips it. Allow exactly that markup back in. The div
// keys must be the literal lowercase 'class'/'data-code' the library sets
// (hast-util-sanitize matches raw property keys); the SVGs are authored in
// camelCase, so camelCase is correct there. Worst case this permits from
// user-authored raw HTML: a decoy div that copies attacker-chosen text on
// click, plus inert static SVGs.
const SANITIZE_SCHEMA = {
  ...defaultSchema,
  tagNames: [...(defaultSchema.tagNames ?? []), 'svg', 'path'],
  attributes: {
    ...defaultSchema.attributes,
    div: [...(defaultSchema.attributes?.div ?? []), ['class', 'copied'], 'data-code'],
    svg: [['className', 'octicon-copy', 'octicon-check'], 'ariaHidden', 'viewBox', 'fill', 'height', 'width'],
    path: ['fillRule', 'd'],
  },
}

export const PREVIEW_OPTIONS = {
  // The preview renders a note the user is writing (or has edited by hand), so
  // only bracketed citations are rewritten: prose like "source:Wikipedia" is
  // the author's own text and must stay as written - the same rule the source
  // full-text view follows (#1694).
  remarkPlugins: [
    remarkCjkFriendly,
    remarkMath,
    [remarkCitations, { bareReferences: false }],
  ] as PluggableList,
  rehypePlugins: [[rehypeSanitize, SANITIZE_SCHEMA], [rehypeKatex, KATEX_OPTIONS]] as PluggableList,
}

/**
 * Preview options including the citation link handling.
 *
 * `remarkCitations` turns `[source:id]` / `[note:id]` / `[source_insight:id]`
 * into `#ref-…` links before sanitizing; the default sanitize schema keeps
 * relative hrefs, so the links survive it. The `a` component then decides what
 * a click does - with a handler it opens the referenced source, note or
 * insight; without one the marker renders as inert text.
 */
export function createPreviewOptions(
  onReferenceClick?: (type: ReferenceType, id: string) => void
) {
  return {
    ...PREVIEW_OPTIONS,
    components: { a: createCompactReferenceLinkComponent(onReferenceClick) },
  }
}

export interface MarkdownEditorProps {
  value?: string
  onChange?: (value?: string) => void
  placeholder?: string
  height?: number
  preview?: 'live' | 'edit' | 'preview'
  hideToolbar?: boolean
  textareaId?: string
  name?: string
  className?: string
  /** Handler for clicked `[source:id]` / `[note:id]` / `[source_insight:id]` citations in the preview. */
  onReferenceClick?: (type: ReferenceType, id: string) => void
}

export const MarkdownEditor = forwardRef<HTMLDivElement, MarkdownEditorProps>(
  ({ value = '', onChange, placeholder, height = 300, preview = 'live', hideToolbar = false, className, textareaId, name, onReferenceClick }, ref) => {
    const { effectiveTheme, hasHydrated } = useTheme()
    const direction = useDirection()

    // Stable identity while the handler is stable: a new previewOptions object
    // on every keystroke would rebuild the preview element each time.
    const previewOptions = useMemo(() => createPreviewOptions(onReferenceClick), [onReferenceClick])

    return (
      <div className={className} ref={ref}>
        {hasHydrated && (
          <MDEditor
            direction={direction}
            value={value}
            onChange={onChange}
            preview={preview}
            height={height}
            hideToolbar={hideToolbar}
            textareaProps={{
              placeholder: placeholder || 'Enter markdown...',
              id: textareaId,
              name: name,
            }}
            previewOptions={previewOptions}
            data-color-mode={effectiveTheme}
          />
        )}
      </div>
    )
  }
)

MarkdownEditor.displayName = 'MarkdownEditor'
