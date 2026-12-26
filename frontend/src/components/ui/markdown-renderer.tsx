'use client'

import ReactMarkdown from 'react-markdown'
import remarkCjkFriendly from 'remark-cjk-friendly'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'

import { MermaidBlock } from '@/components/ui/mermaid-block'
import { useThemeStore } from '@/lib/stores/theme-store'
import { KATEX_OPTIONS } from '@/lib/utils/katex-options'
import { oneDark as darkTheme } from 'react-syntax-highlighter/dist/esm/styles/prism'
import { oneLight as lightTheme } from 'react-syntax-highlighter/dist/esm/styles/prism'
// PrismLight with an explicit language set instead of the full Prism build:
// bundling every refractor grammar costs ~600KB of client JS. Unregistered
// languages fall back to unhighlighted text.
import SyntaxHighlighter from 'react-syntax-highlighter/dist/esm/prism-light'
import bash from 'react-syntax-highlighter/dist/esm/languages/prism/bash'
import c from 'react-syntax-highlighter/dist/esm/languages/prism/c'
import cpp from 'react-syntax-highlighter/dist/esm/languages/prism/cpp'
import csharp from 'react-syntax-highlighter/dist/esm/languages/prism/csharp'
import css from 'react-syntax-highlighter/dist/esm/languages/prism/css'
import diff from 'react-syntax-highlighter/dist/esm/languages/prism/diff'
import docker from 'react-syntax-highlighter/dist/esm/languages/prism/docker'
import go from 'react-syntax-highlighter/dist/esm/languages/prism/go'
import java from 'react-syntax-highlighter/dist/esm/languages/prism/java'
import javascript from 'react-syntax-highlighter/dist/esm/languages/prism/javascript'
import json from 'react-syntax-highlighter/dist/esm/languages/prism/json'
import jsx from 'react-syntax-highlighter/dist/esm/languages/prism/jsx'
import kotlin from 'react-syntax-highlighter/dist/esm/languages/prism/kotlin'
import markdown from 'react-syntax-highlighter/dist/esm/languages/prism/markdown'
import markup from 'react-syntax-highlighter/dist/esm/languages/prism/markup'
import php from 'react-syntax-highlighter/dist/esm/languages/prism/php'
import python from 'react-syntax-highlighter/dist/esm/languages/prism/python'
import r from 'react-syntax-highlighter/dist/esm/languages/prism/r'
import ruby from 'react-syntax-highlighter/dist/esm/languages/prism/ruby'
import rust from 'react-syntax-highlighter/dist/esm/languages/prism/rust'
import sql from 'react-syntax-highlighter/dist/esm/languages/prism/sql'
import swift from 'react-syntax-highlighter/dist/esm/languages/prism/swift'
import tsx from 'react-syntax-highlighter/dist/esm/languages/prism/tsx'
import typescript from 'react-syntax-highlighter/dist/esm/languages/prism/typescript'
import yaml from 'react-syntax-highlighter/dist/esm/languages/prism/yaml'

import { memo, useMemo, useRef } from 'react'
import type {ExtraProps} from 'react-markdown'
import type {ComponentProps, ElementType} from 'react'

import { remarkCitations } from '@/lib/utils/remark-citations'
import { createCompactReferenceLinkComponent, type ReferenceType } from '@/lib/utils/source-references'

const LANGUAGES = {
  bash, c, cpp, csharp, css, diff, docker, go, java, javascript, json, jsx,
  kotlin, markdown, markup, php, python, r, ruby, rust, sql, swift, tsx,
  typescript, yaml,
}
for (const [name, language] of Object.entries(LANGUAGES)) {
  SyntaxHighlighter.registerLanguage(name, language)
}

type Components = {
  [Key in Extract<ElementType, string>]?: ElementType<ComponentProps<Key> & ExtraProps>
}

export interface MarkdownRendererProps {
  children: React.ReactNode
  components?: Components
  /**
   * Called when a `[source:id]` / `[note:id]` / `[source_insight:id]` citation
   * is clicked. Also the switch for `remarkCitations`: passing a handler means
   * the markdown may contain citations and gets them rewritten. Callers that
   * render verbatim text (e.g. a source's own full text, where any token like
   * `source:Wikipedia` must survive) omit the handler.
   */
  onReferenceClick?: (type: ReferenceType, id: string) => void
}

const NO_COMPONENTS: Components = {}

const CLOSING_FENCE = /\n[ \t>]*(`{3,}|~{3,})[ \t]*$/

// While an answer streams in, an unfinished fenced block runs to the end of the
// text. Only a block whose closing fence has arrived is complete enough to draw.
function isFenceClosed(markdown: string, node: ExtraProps['node']): boolean {
  const start = node?.position?.start.offset
  const end = node?.position?.end.offset
  if (start === undefined || end === undefined) {
    return true
  }
  return CLOSING_FENCE.test(markdown.slice(start, end))
}

// Memoized: each render parses the whole Markdown string again, which takes
// seconds for a long source. Parents such as the source chat page re-render on
// every chat state change while the text stays the same.
export const MarkdownRenderer = memo(function MarkdownRenderer({ children, components = NO_COMPONENTS, onReferenceClick }: MarkdownRendererProps) {

  const { getEffectiveTheme } = useThemeStore()
  const isDark = getEffectiveTheme() === 'dark'
  const markdown = String(children)

  // The `code` renderer reads the current text through a ref. React treats a
  // renderer with a new identity as a different component type and remounts
  // what it drew, so the renderer must not change when only the text does.
  const markdownRef = useRef(markdown)
  markdownRef.current = markdown

  // Stable between renders (it only changes with the theme, or when the caller
  // hands in a different click handler). Built inline, the `code` renderer was a
  // new function on every render, which remounted MermaidBlock and lost its
  // diagram and its Show code / Show diagram state. Callers that pass
  // `components` inline do not affect this: only the entries they override are
  // replaced - the chat's numbered citations keep their own `a` renderer.
  const defaultComponents = useMemo<Components>(() => ({
    a: createCompactReferenceLinkComponent(onReferenceClick, { targetBlank: false }),
    p: ({ children }) => <p className="mb-4">{children}</p>,
    h1: ({ children }) => <h1 className="mb-4 mt-6">{children}</h1>,
    h2: ({ children }) => <h2 className="mb-3 mt-5">{children}</h2>,
    h3: ({ children }) => <h3 className="mb-3 mt-4">{children}</h3>,
    h4: ({ children }) => <h4 className="mb-2 mt-4">{children}</h4>,
    h5: ({ children }) => <h5 className="mb-2 mt-3">{children}</h5>,
    h6: ({ children }) => <h6 className="mb-2 mt-3">{children}</h6>,
    li: ({ children }) => <li className="mb-1">{children}</li>,
    ul: ({ children }) => <ul className="mb-4 space-y-1">{children}</ul>,
    ol: ({ children }) => <ol className="mb-4 space-y-1">{children}</ol>,
    table: ({ children }) => (
      <div className="my-4 overflow-x-auto">
        <table className="min-w-full border-collapse border border-border">{children}</table>
      </div>
    ),
    thead: ({ children }) => <thead className="bg-muted">{children}</thead>,
    tbody: ({ children }) => <tbody>{children}</tbody>,
    tr: ({ children }) => <tr className="border-b border-border">{children}</tr>,
    th: ({ children }) => <th className="border border-border px-3 py-2 text-start font-semibold">{children}</th>,
    td: ({ children }) => <td className="border border-border px-3 py-2">{children}</td>,
    code: ({ children, className, node }) => {
      const match = /language-(\w+)/.exec(className || '')
      const isBlock = match || String(children).includes('\n')
      if (!isBlock) {
        return <code className="bg-border rounded px-1 py-0.5">{children}</code>
      }
      const codeBlock = (
        <SyntaxHighlighter
          language={match ? match[1] : 'text'}
          style={isDark ? darkTheme : lightTheme}
          PreTag="div"
          className="text-sm border border-border max-w-full overflow-x-auto"
        >
          {String(children)}
        </SyntaxHighlighter>
      )
      return match?.[1] === 'mermaid' && isFenceClosed(markdownRef.current, node) ? (
        <MermaidBlock source={String(children).trim()} isDark={isDark} codeBlock={codeBlock} />
      ) : (
        codeBlock
      )
    },
  }), [isDark, onReferenceClick])

  return (
    <div className="prose prose-sm prose-neutral dark:prose-invert max-w-none break-words prose-headings:font-semibold prose-a:text-primary prose-a:break-all prose-code:before:content-none prose-code:after:content-none prose-pre:p-0 prose-pre:bg-transparent prose-p:mb-4 prose-p:leading-7 prose-li:mb-2">
        <ReactMarkdown
          remarkPlugins={onReferenceClick
            ? [remarkGfm, remarkCjkFriendly, remarkMath, remarkCitations]
            : [remarkGfm, remarkCjkFriendly, remarkMath]}
          rehypePlugins={[[rehypeKatex, KATEX_OPTIONS]]}
          components={{ ...defaultComponents, ...components }}
        >
          {markdown}
        </ReactMarkdown>
      </div>
  )
})
