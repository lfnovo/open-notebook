import { describe, expect, it } from 'vitest'

import { citationLabel, remarkCitations, splitCitationsInText, type CitationNode } from './remark-citations'

type Options = Parameters<typeof splitCitationsInText>[1]

/** Render the split nodes back to a compact string for readable assertions. */
function compact(value: string, options?: Options): string {
  const nodes = splitCitationsInText(value, options)
  if (!nodes) return value
  return nodes
    .map((node) =>
      node.type === 'text'
        ? node.value ?? ''
        : `{${node.url}:${(node.children ?? []).map((child) => child.value ?? '').join('')}}`
    )
    .join('')
}

/** Run the plugin over a hand-built tree and return the resulting children. */
function rewrite(children: CitationNode[], options?: Parameters<typeof remarkCitations>[0]): CitationNode[] {
  const tree: CitationNode = { type: 'root', children }
  remarkCitations(options)(tree)
  return tree.children ?? []
}

function text(value: string): CitationNode {
  return { type: 'text', value }
}

describe('splitCitationsInText', () => {
  it('rewrites a bracketed source reference into the shared #ref link', () => {
    expect(compact('See [source:mqa344kts3n3xenye5hu] here.')).toBe(
      'See {#ref-source-mqa344kts3n3xenye5hu:[source]} here.'
    )
  })

  it('rewrites a bare reference without brackets', () => {
    expect(compact('Generated from note:abc123.')).toBe('Generated from {#ref-note-abc123:[note]}.')
  })

  it('normalises the insight alias to source_insight', () => {
    expect(compact('[insight:x1]')).toBe('{#ref-source_insight-x1:[insight]}')
    expect(compact('[source_insight:x1]')).toBe('{#ref-source_insight-x1:[insight]}')
  })

  it('skips a repeated type prefix, as parseSourceReferences does', () => {
    expect(compact('[source:source:abc]')).toBe('{#ref-source-abc:[source]}')
  })

  it('skips stacked prefixes of different types, as parseSourceReferences does', () => {
    expect(compact('[insight:source_insight:q1]')).toBe('{#ref-source_insight-q1:[insight]}')
    expect(compact('See source:source_insight:q2.')).toBe('See {#ref-source_insight-q2:[insight]}.')
  })

  it('rewrites every reference of a comma-separated bracket list', () => {
    expect(compact('[source:a, note:b]')).toBe('{#ref-source-a:[source]} {#ref-note-b:[note]}')
    expect(compact('[note:a; source:b]')).toBe('{#ref-note-a:[note]} {#ref-source-b:[source]}')
  })

  it('leaves ordinary brackets untouched', () => {
    expect(splitCitationsInText('See [the note] and [1] for details.')).toBeNull()
    expect(splitCitationsInText('A [list, of, words] stays prose.')).toBeNull()
  })

  it('links a bare reference inside a bracket group that is otherwise prose', () => {
    // `[see source:a]` is not a reference list, so the brackets and the words
    // stay literal - but the bare marker itself is still a citation, exactly
    // like the chat converters treat it.
    expect(compact('[see source:a]')).toBe('[see {#ref-source-a:[source]}]')
  })

  it('keeps the id inside the link so long ids stay distinguishable', () => {
    const nodes = splitCitationsInText('[source:abcdefghij]')
    expect(nodes?.[0].url).toBe('#ref-source-abcdefghij')
  })

  it('does not treat a marker embedded in a word as a citation', () => {
    // `resource:42` contains `source:42` and `footnote:7` contains `note:7`.
    expect(splitCitationsInText('One resource:42 and one footnote:7.')).toBeNull()
    expect(splitCitationsInText('Not a citation: mysource:abc')).toBeNull()
  })

  it('still links a bare marker that starts at a word boundary', () => {
    expect(compact('Taken from (note:abc123).')).toBe('Taken from ({#ref-note-abc123:[note]}).')
    expect(compact('Taken from [source:abc123].')).toBe('Taken from {#ref-source-abc123:[source]}.')
  })

  it('leaves bare markers as prose when bare references are turned off', () => {
    // Prose that merely looks like a marker: the note editor preview renders
    // the user's own writing, so nothing may be cut out of it.
    expect(splitCitationsInText('Read more at source:Wikipedia and note:important.', { bareReferences: false })).toBeNull()
    expect(splitCitationsInText('See source:Wikipedia', { bareReferences: false })).toBeNull()
  })

  it('keeps bracketed citations when bare references are turned off', () => {
    expect(compact('Read more at source:Wikipedia, taken from [source:abc123].', { bareReferences: false })).toBe(
      'Read more at source:Wikipedia, taken from {#ref-source-abc123:[source]}.'
    )
    expect(compact('[note:a, source:b]', { bareReferences: false })).toBe(
      '{#ref-note-a:[note]} {#ref-source-b:[source]}'
    )
  })

  it('leaves a bare marker inside an otherwise prose bracket group alone when bare references are off', () => {
    expect(compact('[see source:a]', { bareReferences: false })).toBe('[see source:a]')
  })

  it('returns null for text without any citation', () => {
    expect(splitCitationsInText('Nothing to see here.')).toBeNull()
  })

  it('does not treat an over-long id as a citation', () => {
    expect(splitCitationsInText(`[source:${'a'.repeat(101)}]`)).toBeNull()
  })
})

describe('remarkCitations', () => {
  it('rewrites citation text inside a paragraph', () => {
    const result = rewrite([{ type: 'paragraph', children: [text('From [source:abc] and note:def.')] }])

    expect(result[0].children?.map((child) => child.type)).toEqual(['text', 'link', 'text', 'link', 'text'])
    expect(result[0].children?.[1]).toMatchObject({ type: 'link', url: '#ref-source-abc' })
    expect(result[0].children?.[3]).toMatchObject({ type: 'link', url: '#ref-note-def' })
  })

  it('rewrites citations nested deeper (list items, emphasis)', () => {
    const result = rewrite([
      {
        type: 'list',
        children: [
          {
            type: 'listItem',
            children: [{ type: 'emphasis', children: [text('point [source:abc]')] }],
          },
        ],
      },
    ])

    const emphasis = result[0].children?.[0].children?.[0]
    expect(emphasis?.children?.map((child) => child.type)).toEqual(['text', 'link'])
  })

  it.each(['code', 'inlineCode', 'html', 'link', 'linkReference'])(
    'leaves text inside %s untouched',
    (type) => {
      const result = rewrite([{ type, children: [text('keep [source:abc]')] }])
      expect(result[0].children?.[0].value).toBe('keep [source:abc]')
    }
  )

  it('leaves bare prose alone but still links bracketed citations with bareReferences off', () => {
    const result = rewrite(
      [{ type: 'paragraph', children: [text('From source:Wikipedia and note:important, see [source:abc123].')] }],
      { bareReferences: false }
    )

    expect(result[0].children?.map((child) => child.type)).toEqual(['text', 'link', 'text'])
    expect(result[0].children?.[0].value).toBe('From source:Wikipedia and note:important, see ')
    expect(result[0].children?.[1]).toMatchObject({ type: 'link', url: '#ref-source-abc123' })
    expect(result[0].children?.[2].value).toBe('.')
  })

  it('does not produce nested links for a citation inside a link label', () => {
    const result = rewrite([
      {
        type: 'paragraph',
        children: [{ type: 'link', url: 'https://example.com', children: [text('[source:abc]')] }],
      },
    ])

    const link = result[0].children?.[0]
    expect(link?.children?.map((child) => child.type)).toEqual(['text'])
  })
})

describe('citationLabel', () => {
  it('maps source_insight to the short insight label', () => {
    expect(citationLabel('source_insight')).toBe('insight')
    expect(citationLabel('source')).toBe('source')
    expect(citationLabel('note')).toBe('note')
  })
})
