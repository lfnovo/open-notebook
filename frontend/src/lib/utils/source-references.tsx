import React from 'react'
import { FileText, Lightbulb, FileEdit } from 'lucide-react'

import { splitCitationsInText } from './remark-citations'
import { useTranslation } from '@/lib/hooks/use-translation'

export type ReferenceType = 'source' | 'note' | 'source_insight'

/**
 * Locale keys for the compact citation label: the words the app already
 * translates for these record types (all 14 locales have them).
 */
const CITATION_LABEL_KEYS: Record<ReferenceType, string> = {
  source: 'common.source',
  note: 'common.note',
  source_insight: 'common.insight',
}

/**
 * Localized word for a citation's type. Falls back to the word the marker uses
 * (`source`, `note`, `insight`) when the locale has no such key, so a missing
 * translation degrades to the previous behaviour instead of showing a key.
 */
export function citationTypeLabel(type: ReferenceType, translate: (key: string) => string): string {
  const key = CITATION_LABEL_KEYS[type]
  const translated = translate(key)
  return translated === key ? type.replace('source_insight', 'insight') : translated
}

export interface ParsedReference {
  type: ReferenceType
  id: string
  originalText: string
  startIndex: number
  endIndex: number
}

// ExtractedReference and ExtractedReferences are kept for backward compatibility
// but not currently used in the codebase
export interface ExtractedReference {
  type: ReferenceType
  id: string
  originalText: string
  placeholder: string
}

export interface ExtractedReferences {
  processedText: string
  references: ExtractedReference[]
}

export interface ReferenceData {
  number: number
  type: ReferenceType
  id: string
}

// One or more type prefixes, then the id. Models sometimes stack prefixes
// (`source:source:abc`, or `insight:source_insight:abc` when they put the short
// alias before an id that already carries its table): all of them are skipped.
// Each prefix must be followed by `:`, so `source` never matches the start of
// `source_insight:`; the order of the alternation does not matter.
// A new RegExp per call: the global flag keeps its position in lastIndex.
function referencePattern(): RegExp {
  return /((?:(?:source_insight|insight|note|source):)+)([a-zA-Z0-9_]+)/g
}

// The type of a reference is its last prefix, the one written next to the id.
// `insight:` is an alias for `source_insight`.
function referenceType(prefixes: string): ReferenceType {
  const last = prefixes.slice(0, -1).split(':').pop()
  return (last === 'insight' ? 'source_insight' : last) as ReferenceType
}

/**
 * Parse source references from text
 *
 * Handles various formats:
 * - [source:abc123] → single reference
 * - [note:a], [note:b] → multiple references
 * - [note:a, note:b] → comma-separated references (edge case from LLM)
 * - Mixed: [source:x, note:y, source_insight:z]
 *
 * @param text - Text containing references
 * @returns Array of parsed references
 */
export function parseSourceReferences(text: string): ParsedReference[] {
  // Match pattern: (source_insight|insight|note|source):alphanumeric_id
  // This handles references both inside and outside brackets.
  // `insight:` is accepted as an alias for `source_insight` — some models emit the
  // short form — and normalized below so all downstream rendering (icon, link,
  // click handler) treats it identically. Keep `source_insight` first in the
  // alternation so it wins over the `insight` alias.
  // Stacked prefixes (`source:source:abc`, `insight:source_insight:abc`; some
  // models emit them) are skipped, so the id is `abc`: see referencePattern.
  const pattern = referencePattern()
  const matches: ParsedReference[] = []

  let match
  while ((match = pattern.exec(text)) !== null) {
    const type = referenceType(match[1])
    const id = match[2]

    matches.push({
      type,
      id,
      originalText: match[0],
      startIndex: match.index,
      endIndex: pattern.lastIndex
    })
  }

  return matches
}

/**
 * Convert source references in text to clickable React elements
 *
 * @param text - Text containing references
 * @param onReferenceClick - Callback when reference is clicked (type, id)
 * @returns React nodes with clickable reference buttons
 */
export function convertSourceReferences(
  text: string,
  onReferenceClick: (type: ReferenceType, id: string) => void
): React.ReactNode {
  const matches = parseSourceReferences(text)

  if (matches.length === 0) return text

  const parts: React.ReactNode[] = []
  let lastIndex = 0

  matches.forEach((match, idx) => {
    // Check if there are brackets before the match
    const beforeMatch = text.substring(Math.max(0, match.startIndex - 2), match.startIndex)
    const hasDoubleBracketBefore = beforeMatch === '[['
    const hasSingleBracketBefore = beforeMatch.endsWith('[') && !hasDoubleBracketBefore

    // Determine where to start including text
    let textStartIndex = lastIndex
    if (hasDoubleBracketBefore && lastIndex === match.startIndex - 2) {
      textStartIndex = match.startIndex - 2
    } else if (hasSingleBracketBefore && lastIndex === match.startIndex - 1) {
      textStartIndex = match.startIndex - 1
    }

    // Add text before match (excluding brackets we'll include in the button)
    if (textStartIndex < match.startIndex && lastIndex < textStartIndex) {
      parts.push(text.substring(lastIndex, textStartIndex))
    } else if (lastIndex < match.startIndex && !hasSingleBracketBefore && !hasDoubleBracketBefore) {
      parts.push(text.substring(lastIndex, match.startIndex))
    }

    // Check if there are brackets after the match
    const afterMatch = text.substring(match.endIndex, Math.min(text.length, match.endIndex + 2))
    const hasDoubleBracketAfter = afterMatch === ']]'
    const hasSingleBracketAfter = afterMatch.startsWith(']') && !hasDoubleBracketAfter

    // Determine the display text with appropriate brackets
    let displayText = match.originalText
    if (hasDoubleBracketBefore && hasDoubleBracketAfter) {
      displayText = `[[${match.originalText}]]`
    } else if (hasSingleBracketBefore && hasSingleBracketAfter) {
      displayText = `[${match.originalText}]`
    } else {
      displayText = match.originalText
    }

    // Add clickable reference button
    parts.push(
      <button
        key={`ref-${idx}-${match.type}-${match.id}`}
        onClick={(e) => {
          e.preventDefault()
          e.stopPropagation()
          onReferenceClick(match.type, match.id)
        }}
        className="text-primary hover:underline cursor-pointer inline font-medium"
        type="button"
      >
        {displayText}
      </button>
    )

    // Update lastIndex to skip the closing brackets
    if (hasDoubleBracketAfter) {
      lastIndex = match.endIndex + 2
    } else if (hasSingleBracketAfter) {
      lastIndex = match.endIndex + 1
    } else {
      lastIndex = match.endIndex
    }
  })

  // Add remaining text
  if (lastIndex < text.length) {
    parts.push(text.substring(lastIndex))
  }

  return <>{parts}</>
}

/**
 * Convert references in text to markdown links
 * Use this BEFORE passing text to ReactMarkdown
 *
 * Handles complex patterns including:
 * - Plain references: source:abc → [source:abc](#ref-source-abc)
 * - Bracketed: [source:abc] → [[source:abc]](#ref-source-abc)
 * - Double brackets: [[source:abc]] → [[[source:abc]]](#ref-source-abc)
 * - With bold: [**source:abc**] → [**source:abc**](#ref-source-abc)
 * - After commas: [source:a, note:b] → each converted separately
 * - Nested: [**source:a**, [source_insight:b]] → both converted
 *
 * Uses greedy matching to catch all references regardless of surrounding context.
 *
 * @param text - Original text with references
 * @returns Text with references converted to markdown links
 */
export function convertReferencesToMarkdownLinks(text: string): string {
  // Step 1: Find ALL references using simple greedy pattern.
  // `insight:` is accepted as an alias for `source_insight` and normalized below.
  // Stacked prefixes (`source:source:abc`) are skipped, as in parseSourceReferences.
  const refPattern = referencePattern()
  const references: Array<{ type: string; id: string; index: number; length: number }> = []

  let match
  while ((match = refPattern.exec(text)) !== null) {
    const id = match[2]

    // Validate the reference
    if (!id || id.length === 0 || id.length > 100) {
      continue // Skip invalid references
    }

    // The `insight` alias is normalized so the href/display use the canonical type
    const type = referenceType(match[1])

    references.push({
      type,
      id,
      index: match.index,
      length: match[0].length
    })
  }

  // If no references found, return original text
  if (references.length === 0) return text

  // Step 2: Process references from end to start (to preserve indices)
  let result = text
  for (let i = references.length - 1; i >= 0; i--) {
    const ref = references[i]
    const refStart = ref.index
    const refEnd = refStart + ref.length
    const refText = `${ref.type}:${ref.id}`

    // Step 3: Analyze context around the reference
    // Look back up to 50 chars for opening brackets/bold markers
    const contextBefore = result.substring(Math.max(0, refStart - 50), refStart)
    // Look ahead up to 50 chars for closing brackets/bold markers
    const contextAfter = result.substring(refEnd, Math.min(result.length, refEnd + 50))

    // Determine display text by checking immediate surroundings
    let displayText = refText
    let replaceStart = refStart
    let replaceEnd = refEnd

    // Check for double brackets [[ref]]
    if (contextBefore.endsWith('[[') && contextAfter.startsWith(']]')) {
      displayText = `[[${refText}]]`
      replaceStart = refStart - 2
      replaceEnd = refEnd + 2
    }
    // Check for single brackets [ref]
    else if (contextBefore.endsWith('[') && contextAfter.startsWith(']')) {
      displayText = `[${refText}]`
      replaceStart = refStart - 1
      replaceEnd = refEnd + 1
    }
    // Check for bold with brackets [**ref**]
    else if (contextBefore.endsWith('[**') && contextAfter.startsWith('**]')) {
      displayText = `[**${refText}**]`
      replaceStart = refStart - 3
      replaceEnd = refEnd + 3
    }
    // Check for just bold **ref**
    else if (contextBefore.endsWith('**') && contextAfter.startsWith('**')) {
      displayText = `**${refText}**`
      replaceStart = refStart - 2
      replaceEnd = refEnd + 2
    }
    // Plain reference (no brackets)
    else {
      displayText = refText
    }

    // Step 4: Build the markdown link
    const href = `#ref-${ref.type}-${ref.id}`
    const markdownLink = `[${displayText}](${href})`

    // Step 5: Replace in the result string
    result = result.substring(0, replaceStart) + markdownLink + result.substring(replaceEnd)
  }

  return result
}

/**
 * Create a custom link component for ReactMarkdown that handles reference links
 *
 * @param onReferenceClick - Callback for when a reference link is clicked
 * @returns React component for rendering links
 */
export function createReferenceLinkComponent(
  onReferenceClick: (type: ReferenceType, id: string) => void
) {
  const ReferenceLinkComponent = ({
    href,
    children,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & {
    href?: string
    children?: React.ReactNode
  }) => {
    // Check if this is a reference link (starts with #ref-)
    if (href?.startsWith('#ref-')) {
      // Parse: #ref-source-abc123 → type=source, id=abc123
      const parts = href.substring(5).split('-') // Remove '#ref-'
      const type = parts[0] as ReferenceType
      const id = parts.slice(1).join('-') // Rejoin in case ID has dashes

      // Select appropriate icon based on reference type
      const IconComponent =
        type === 'source' ? FileText :
        type === 'source_insight' ? Lightbulb :
        FileEdit // note

      return (
        <button
          onClick={(e) => {
            e.preventDefault()
            e.stopPropagation()
            onReferenceClick(type, id)
          }}
          className="text-primary hover:underline cursor-pointer inline font-medium"
          type="button"
        >
          <IconComponent className="h-3 w-3 inline me-1" aria-hidden="true" />
          {children}
        </button>
      )
    }

    // Regular link - open in new tab
    return (
      <a href={href} target="_blank" rel="noopener noreferrer" {...props} className="text-primary hover:underline">
        {children}
      </a>
    )
  }

  ReferenceLinkComponent.displayName = 'ReferenceLinkComponent'
  return ReferenceLinkComponent
}

/**
 * Convert references in text to compact numbered format with reference list
 *
 * This function transforms verbose inline references like [source:abc123] into
 * compact numbered citations [1], [2], etc., and appends a "References:" section
 * at the bottom of the message with the full reference details.
 *
 * Algorithm:
 * 1. Parse all references using parseSourceReferences()
 * 2. Build a reference map to deduplicate and assign numbers
 * 3. Replace inline references with numbered citations
 * 4. Append reference list at the bottom
 *
 * @param text - Original text with references
 * @param referencesLabel - Locales label for "References" title (default: "References")
 * @returns Text with numbered citations and reference list appended
 *
 * @example
 * Input: "See [source:abc] and [note:xyz]. Also [source:abc] again."
 * Output: "See [1] and [2]. Also [1] again.\n\nReferences:\n[1] - [source:abc]\n[2] - [note:xyz]"
 */
export function convertReferencesToCompactMarkdown(text: string, referencesLabel: string = 'References'): string {
  // Step 1: Parse all references using existing function
  const references = parseSourceReferences(text)

  // Step 2: If no references found, return original text
  if (references.length === 0) {
    return text
  }

  // Step 3: Build reference map (deduplicate and assign numbers)
  const referenceMap = new Map<string, ReferenceData>()
  let nextNumber = 1

  for (const reference of references) {
    const key = `${reference.type}:${reference.id}`
    if (!referenceMap.has(key)) {
      referenceMap.set(key, {
        number: nextNumber++,
        type: reference.type,
        id: reference.id
      })
    }
  }

  // Step 4: Replace references with numbered citations (process from end to start)
  let result = text
  for (let i = references.length - 1; i >= 0; i--) {
    const reference = references[i]
    const key = `${reference.type}:${reference.id}`
    const refData = referenceMap.get(key)!
    const number = refData.number

    // Analyze context around the reference
    const refStart = reference.startIndex
    const refEnd = reference.endIndex
    const contextBefore = result.substring(Math.max(0, refStart - 2), refStart)
    const contextAfter = result.substring(refEnd, Math.min(result.length, refEnd + 2))

    // Determine what to replace based on bracket context
    let replaceStart = refStart
    let replaceEnd = refEnd

    // Check for double brackets [[ref]]
    if (contextBefore === '[[' && contextAfter.startsWith(']]')) {
      replaceStart = refStart - 2
      replaceEnd = refEnd + 2
    }
    // Check for single brackets [ref]
    else if (contextBefore.endsWith('[') && contextAfter.startsWith(']')) {
      replaceStart = refStart - 1
      replaceEnd = refEnd + 1
    }

    // Build the numbered citation with full reference in href
    const citationLink = `[${number}](#ref-${reference.type}-${reference.id})`

    // Replace in the result string
    result = result.substring(0, replaceStart) + citationLink + result.substring(replaceEnd)
  }

  // Step 5: Build reference list
  const refListLines: string[] = [`\n\n${referencesLabel}:`]

  // Iterate through reference map in insertion order (Map preserves order)
  for (const [, refData] of referenceMap) {
    const refListItem = `[${refData.number}] - [${refData.type}:${refData.id}](#ref-${refData.type}-${refData.id})`
    refListLines.push(refListItem)
  }

  // Step 6: Append reference list to result
  result = result + refListLines.join('\n')

  return result
}

const PROTECTED_IN_PREVIEW = /```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]*`|\]\([^)\n]*\)|https?:\/\/[^\s<>()\]]+/g

/**
 * Replace citation markers with their compact label, for surfaces that render
 * plain text and cannot host a link (e.g. the note card preview).
 *
 * `[source:abc123]` / `[note:xyz]` → `[source]`, `[note]`,
 * `[source_insight:x]` → `[insight]`. Ordinary brackets (`[see above]`) and
 * everything else are left untouched - including unbracketed tokens such as
 * `source:Wikipedia`, which are the note author's own prose here exactly as in
 * the editor preview. Uses the same splitter and the same option as the remark
 * plugin, so the card preview and the editor preview never disagree about what
 * counts as a citation.
 *
 * @param text - Plain text that may contain citation markers
 * @returns the text with compact markers
 */
export function compactReferenceMarkers(
  text: string,
  labelFor?: (type: ReferenceType) => string
): string {
  // Code spans, fenced blocks and link destinations are left verbatim: a
  // `[source:abc]` typed inside a code sample is text, not a citation, and a
  // URL must never be rewritten.
  const protectedSpans: Array<{ start: number; end: number }> = []
  PROTECTED_IN_PREVIEW.lastIndex = 0
  let span: RegExpExecArray | null
  while ((span = PROTECTED_IN_PREVIEW.exec(text)) !== null) {
    protectedSpans.push({ start: span.index, end: span.index + span[0].length })
  }

  if (protectedSpans.length === 0) return compactPlainText(text, labelFor)

  let result = ''
  let cursor = 0
  for (const protectedSpan of protectedSpans) {
    result += compactPlainText(text.slice(cursor, protectedSpan.start), labelFor)
    result += text.slice(protectedSpan.start, protectedSpan.end)
    cursor = protectedSpan.end
  }
  return result + compactPlainText(text.slice(cursor), labelFor)
}

function compactPlainText(
  text: string,
  labelFor?: (type: ReferenceType) => string
): string {
  // Bracketed citations only, matching the note editor preview: the card shows
  // the note's own prose, so `source:Wikipedia` must survive here too.
  const nodes = splitCitationsInText(text, { bareReferences: false })
  if (!nodes) return text

  return nodes
    .map((node) => {
      if (node.type === 'text') return node.value ?? ''
      const reference = parseReferenceHref(node.url)
      if (reference && labelFor) return `[${labelFor(reference.type)}]`
      return (node.children ?? []).map((child) => child.value ?? '').join('')
    })
    .join('')
}

/**
 * Parse a `#ref-<type>-<id>` href into its type and id.
 *
 * @param href - Link target, e.g. `#ref-source-abc123`
 * @returns the parsed reference, or `null` when the href is not a reference
 * link or names an unknown type
 */
export function parseReferenceHref(href?: string): { type: ReferenceType; id: string } | null {
  if (!href?.startsWith('#ref-')) return null

  // Parse: #ref-source-abc123 → type=source, id=abc123
  const parts = href.substring(5).split('-') // Remove '#ref-'
  const type = parts[0]
  const validTypes: ReferenceType[] = ['source', 'source_insight', 'note']
  if (!validTypes.includes(type as ReferenceType)) return null

  return { type: type as ReferenceType, id: parts.slice(1).join('-') } // Rejoin in case ID has dashes
}

/**
 * Create a custom link component for ReactMarkdown that handles compact reference links
 *
 * This component handles two types of reference links:
 * 1. Numbered citations in text: [1](#ref-source-abc123)
 * 2. Reference list items: [source:abc123](#ref-source-abc123)
 *
 * Both use the same href format: #ref-{type}-{id}
 * The component extracts the type and id from the href and triggers the click handler.
 *
 * @param onReferenceClick - Callback for when a reference link is clicked. When
 * omitted, a reference renders as a non-clickable marker instead of a link
 * that would navigate to a non-existent `#ref-…` anchor (markdown surfaces
 * without a modal manager must not degrade into dead links).
 * @returns React component for rendering links in ReactMarkdown
 *
 * @example
 * const LinkComponent = createCompactReferenceLinkComponent((type, id) => openModal(type, id))
 * <ReactMarkdown components={{ a: LinkComponent }}>...</ReactMarkdown>
 */
export function createCompactReferenceLinkComponent(
  onReferenceClick?: (type: ReferenceType, id: string) => void,
  options: { targetBlank?: boolean } = {}
) {
  // Ordinary links open in a new tab where the app already did that (chat and
  // search); MarkdownRenderer passes targetBlank:false to keep the plain
  // anchor behaviour its surfaces had before citations were rendered here.
  const targetBlank = options.targetBlank ?? true

  const CompactReferenceLinkComponent = ({
    href,
    children,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & {
    href?: string
    children?: React.ReactNode
  }) => {
    const { t } = useTranslation()
    const reference = parseReferenceHref(href)
    // Set by the remark plugin only. Numbered citations the chat builds by
    // string pre-processing carry no marker, so their `[1]` label is kept.
    const generatedType = (props as Record<string, unknown>)['data-citation']

    if (reference) {
      const label =
        typeof generatedType === 'string' ? `[${citationTypeLabel(reference.type, t)}]` : children

      if (!onReferenceClick) {
        return <span className="text-primary font-medium">{label}</span>
      }

      return (
        <button
          onClick={(e) => {
            e.preventDefault()
            e.stopPropagation()
            onReferenceClick(reference.type, reference.id)
          }}
          className="text-primary hover:underline cursor-pointer inline font-medium"
          type="button"
        >
          {label}
        </button>
      )
    }

    // Regular link
    return (
      <a
        href={href}
        {...props}
        {...(targetBlank ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
        className="text-primary hover:underline"
      >
        {children}
      </a>
    )
  }

  CompactReferenceLinkComponent.displayName = 'CompactReferenceLinkComponent'
  return CompactReferenceLinkComponent
}

/**
 * Legacy function for backward compatibility
 * Converts old Link-based references to new click handler approach
 *
 * @deprecated Use extractReferences + replacePlaceholdersWithButtons instead
 */
export function convertSourceReferencesLegacy(text: string): React.ReactNode {
  // For legacy support, just return text as-is
  // Components should migrate to new convertSourceReferences function
  return text
}
