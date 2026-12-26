/**
 * Remark plugin: render `[source:id]`, `[note:id]` and `[source_insight:id]`
 * markers as `#ref-<type>-<id>` links, so every markdown surface that runs
 * this plugin (the MarkdownRenderer and the note editor's preview) shows the
 * same citation instead of the raw marker text.
 *
 * The rewrite works on mdast text nodes, which means it never touches code
 * blocks, inline code or raw HTML - only prose. Text inside an existing link
 * is skipped too, so a citation can never nest inside another link.
 *
 * The emitted href is the same one `convertReferencesToCompactMarkdown()` and
 * `convertReferencesToMarkdownLinks()` already produce, so the existing link
 * components (`createCompactReferenceLinkComponent()`,
 * `createReferenceLinkComponent()`) and the `#ref-` parsing in
 * `source-references.tsx` keep working unchanged.
 *
 * Written without a dependency on `unist-util-visit`: the walk is 15 lines and
 * the repository does not ship that package as a direct dependency.
 */

/**
 * The one reference pattern, shared with the converters in
 * `./source-references` so a marker rendered by this plugin is exactly a
 * marker they recognise: one or more type prefixes, then the id.
 * - Models sometimes stack prefixes (`source:source:abc`, or
 *   `insight:source_insight:abc` when they put the short alias before an id
 *   that already carries its table): all of them are skipped, the id is `abc`.
 * - Each prefix must be followed by `:`, so `source` never matches the start
 *   of `source_insight:`; the order of the alternation does not matter.
 */
export const REFERENCE_SOURCE = '((?:(?:source_insight|insight|note|source):)+)([a-zA-Z0-9_]+)'
const MAX_ID_LENGTH = 100

// Sticky patterns: `exec()` must match exactly at `lastIndex`, which is what
// the scanner below needs - a non-sticky pattern would happily match further
// right and silently swallow the text in between.
const REFERENCE_AT = new RegExp(REFERENCE_SOURCE, 'y')
const BRACKET_GROUP_AT = /\[([^[\]\n]+)\]/y
const SEPARATORS_ONLY = /[\s,;]*/y

export type CitationType = 'source' | 'note' | 'source_insight'

export interface RemarkCitationsOptions {
  /**
   * Also rewrite markers without brackets, e.g. `note:abc123`. Default `true`,
   * because a model answer may cite that way. Turn it off for text the user
   * wrote themselves: a note saying "read source:Wikipedia" must stay as
   * written, while its bracketed `[source:id]` citations still become links.
   */
  bareReferences?: boolean
}

/** Minimal mdast shape - only what this plugin reads and writes. */
export interface CitationNode {
  type: string
  value?: string
  url?: string
  title?: string | null
  children?: CitationNode[]
  data?: {
    hProperties?: Record<string, string>
  }
}

// Parents whose children must not be rewritten: links (no nesting), code and
// raw HTML (not prose).
const SKIP_PARENTS = new Set(['link', 'linkReference', 'definition', 'code', 'inlineCode', 'html'])

/** Short, human-readable label used for the compact citation marker. */
export function citationLabel(type: CitationType): string {
  return type === 'source_insight' ? 'insight' : type
}

/**
 * The type of a reference is its last prefix, the one written next to the id.
 * `insight:` is an alias for `source_insight` (some models emit the short form).
 */
export function referenceType(prefixes: string): CitationType {
  const last = prefixes.slice(0, -1).split(':').pop()
  return (last === 'insight' ? 'source_insight' : last) as CitationType
}

function linkNode(type: CitationType, id: string): CitationNode {
  return {
    type: 'link',
    url: `#ref-${type}-${id}`,
    // Marked as plugin-generated so the link component can localize the label
    // at render time; the text child stays as a fallback for consumers that do
    // not render through that component (serialized markdown, tests).
    data: { hProperties: { 'data-citation': type } },
    children: [{ type: 'text', value: `[${citationLabel(type)}]` }],
  }
}

function textNode(value: string): CitationNode {
  return { type: 'text', value }
}

// A bare marker only counts at a word boundary: `resource:42` contains
// `source:42` and `footnote:7` contains `note:7`, and neither is a citation.
// Bracketed markers (`[source:42]`) need no such guard - the brackets already
// say what the text means.
const WORD_CHARACTER = /[a-zA-Z0-9_]/

function isWordCharacter(character: string | undefined): boolean {
  return character !== undefined && WORD_CHARACTER.test(character)
}

function readReferenceAt(value: string, index: number): { type: CitationType; id: string; end: number } | null {
  REFERENCE_AT.lastIndex = index
  const match = REFERENCE_AT.exec(value)
  if (!match) return null
  if (match[2].length > MAX_ID_LENGTH) return null
  return { type: referenceType(match[1]), id: match[2], end: REFERENCE_AT.lastIndex }
}

/**
 * Parse the inside of a bracket group as a reference list
 * (`source:a`, `source:a, note:b`, `source:a; note:b`, `source:a note:b`).
 *
 * @returns the references, or `null` when the group is ordinary prose such as
 * `[see the note]` - those brackets must stay literal text.
 */
function referencesInGroup(content: string): Array<{ type: CitationType; id: string }> | null {
  const references: Array<{ type: CitationType; id: string }> = []
  let index = 0

  while (index < content.length) {
    SEPARATORS_ONLY.lastIndex = index
    const separators = SEPARATORS_ONLY.exec(content)
    if (separators && separators[0].length > 0) {
      index += separators[0].length
      continue
    }

    const reference = readReferenceAt(content, index)
    if (!reference) return null
    references.push({ type: reference.type, id: reference.id })
    index = reference.end
  }

  return references.length > 0 ? references : null
}

/**
 * Split one mdast text value into text and citation-link nodes.
 *
 * @returns the replacement nodes, or `null` when the text holds no citation
 * (the caller can then leave the node untouched).
 */
export function splitCitationsInText(
  value: string,
  options: RemarkCitationsOptions = {}
): CitationNode[] | null {
  const bareReferences = options.bareReferences !== false
  const nodes: CitationNode[] = []
  let pending = ''
  let index = 0
  let found = false

  const flushPending = () => {
    if (pending) {
      nodes.push(textNode(pending))
      pending = ''
    }
  }

  while (index < value.length) {
    if (value[index] === '[') {
      BRACKET_GROUP_AT.lastIndex = index
      const group = BRACKET_GROUP_AT.exec(value)
      const references = group ? referencesInGroup(group[1]) : null
      if (group && references) {
        flushPending()
        references.forEach((reference, position) => {
          if (position > 0) nodes.push(textNode(' '))
          nodes.push(linkNode(reference.type, reference.id))
        })
        found = true
        index = BRACKET_GROUP_AT.lastIndex
        continue
      }
      pending += value[index]
      index++
      continue
    }

    const reference =
      bareReferences && !isWordCharacter(value[index - 1]) ? readReferenceAt(value, index) : null
    if (reference) {
      flushPending()
      nodes.push(linkNode(reference.type, reference.id))
      found = true
      index = reference.end
      continue
    }

    pending += value[index]
    index++
  }

  flushPending()
  return found ? nodes : null
}

function rewriteChildren(node: CitationNode, options: RemarkCitationsOptions): void {
  const children = node.children
  if (!children) return

  for (let index = 0; index < children.length; index++) {
    const child = children[index]

    if (child.type === 'text' && typeof child.value === 'string') {
      const replacement = splitCitationsInText(child.value, options)
      if (replacement) {
        children.splice(index, 1, ...replacement)
        index += replacement.length - 1
      }
      continue
    }

    if (!SKIP_PARENTS.has(child.type)) {
      rewriteChildren(child, options)
    }
  }
}

/**
 * The remark plugin itself. Register it in a remark plugin list, e.g.
 * `remarkPlugins={[remarkGfm, remarkCitations]}`.
 */
export function remarkCitations(options: RemarkCitationsOptions = {}) {
  return (tree: CitationNode): void => {
    rewriteChildren(tree, options)
  }
}
