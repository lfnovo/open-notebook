import { describe, expect, it } from 'vitest'
import {
  citationTypeLabel,
  compactReferenceMarkers,
  convertReferencesToMarkdownLinks,
  parseReferenceHref,
  parseSourceReferences,
} from './source-references'

describe('parseSourceReferences', () => {
  it('reads plain and bracketed references', () => {
    const refs = parseSourceReferences('See [source:abc] and note:xyz.')
    expect(refs.map((r) => `${r.type}:${r.id}`)).toEqual(['source:abc', 'note:xyz'])
  })

  it('skips a repeated prefix', () => {
    const refs = parseSourceReferences('As shown in [source:source:abc] and [note:note:note:xyz]')
    expect(refs.map((r) => `${r.type}:${r.id}`)).toEqual(['source:abc', 'note:xyz'])
  })

  it('skips stacked prefixes of different types', () => {
    const refs = parseSourceReferences('See [insight:source_insight:q1] and [source:source_insight:q2]')
    expect(refs.map((r) => `${r.type}:${r.id}`)).toEqual(['source_insight:q1', 'source_insight:q2'])
  })

  it('keeps the insight alias', () => {
    expect(parseSourceReferences('[insight:insight:q1]')[0]).toMatchObject({ type: 'source_insight', id: 'q1' })
  })
})

describe('convertReferencesToMarkdownLinks', () => {
  it('links a repeated prefix to the real id', () => {
    const out = convertReferencesToMarkdownLinks('As shown in [source:source:abc].')
    expect(out).toContain('#ref-source-abc')
    expect(out).not.toContain('source:source')
  })

  it('links stacked prefixes of different types to the real id', () => {
    const out = convertReferencesToMarkdownLinks('Summary [insight:source_insight:q1].')
    expect(out).toContain('#ref-source_insight-q1')
    expect(out).not.toContain('source_insight:source_insight')
  })
})

describe('parseReferenceHref', () => {
  it('reads the type and id out of a reference href', () => {
    expect(parseReferenceHref('#ref-source-abc123')).toEqual({ type: 'source', id: 'abc123' })
    expect(parseReferenceHref('#ref-note-a-b-c')).toEqual({ type: 'note', id: 'a-b-c' })
    expect(parseReferenceHref('#ref-source_insight-q1')).toEqual({ type: 'source_insight', id: 'q1' })
  })

  it('rejects hrefs that are not reference links or name an unknown type', () => {
    expect(parseReferenceHref('https://example.com')).toBeNull()
    expect(parseReferenceHref('#ref-unknown-abc')).toBeNull()
    expect(parseReferenceHref(undefined)).toBeNull()
  })
})

describe('compactReferenceMarkers', () => {
  it('replaces a bracketed marker with its compact label', () => {
    expect(compactReferenceMarkers('Answer [source:mqa344kts3n3xenye5hu] done.')).toBe(
      'Answer [source] done.'
    )
  })

  it('compacts a bracketed reference list but leaves a bare token alone', () => {
    // The card shows the note's own prose, so it follows the editor preview:
    // only bracketed markers are citations there.
    expect(compactReferenceMarkers('[source:a, note:b] and insight:c')).toBe(
      '[source] [note] and insight:c'
    )
    expect(compactReferenceMarkers('Read more at source:Wikipedia and note:important.')).toBe(
      'Read more at source:Wikipedia and note:important.'
    )
  })

  it('leaves prose brackets and non-reference text alone', () => {
    expect(compactReferenceMarkers('See [the note] (2024) - nothing to link.')).toBe(
      'See [the note] (2024) - nothing to link.'
    )
  })

  it('localizes the compact label through the shared keys, and falls back to the marker word', () => {
    const de = (key: string) =>
      ({ 'common.source': 'Quelle', 'common.note': 'Notiz', 'common.insight': 'Erkenntnis' })[key] ??
      key

    expect(citationTypeLabel('source', de)).toBe('Quelle')
    expect(citationTypeLabel('note', de)).toBe('Notiz')
    expect(citationTypeLabel('source_insight', de)).toBe('Erkenntnis')

    // A locale without the key must not surface the key itself.
    expect(citationTypeLabel('source', (key) => key)).toBe('source')
    expect(citationTypeLabel('source_insight', (key) => key)).toBe('insight')
  })

  it('applies a supplied label function to the compact marker', () => {
    expect(
      compactReferenceMarkers('[source:a] and [source_insight:b]', (type) =>
        type === 'source' ? 'Quelle' : 'Erkenntnis'
      )
    ).toBe('[Quelle] and [Erkenntnis]')
  })

  it('leaves citation-shaped text in code and link destinations verbatim', () => {
    expect(
      compactReferenceMarkers('Use `[source:abc]` in prose, not in code:\n```\n[source:abc]\n```')
    ).toBe('Use `[source:abc]` in prose, not in code:\n```\n[source:abc]\n```')

    // A URL that happens to contain a marker must not be rewritten - neither
    // as a link destination nor as a bare URL in prose.
    expect(compactReferenceMarkers('[docs](https://example.com/source:abc)')).toBe(
      '[docs](https://example.com/source:abc)'
    )
    expect(compactReferenceMarkers('See https://example.com/source:abc for details.')).toBe(
      'See https://example.com/source:abc for details.'
    )
  })
})
