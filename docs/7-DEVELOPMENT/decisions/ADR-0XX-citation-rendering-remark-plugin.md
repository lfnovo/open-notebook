# ADR-0XX: Citations render through one remark plugin, not per-surface string pre-processing

- **Status**: Accepted
- **Date**: 2026-11
- **Related**: #1647, #1650, #294, [ADR-003](ADR-003-streamlit-to-nextjs.md) (Next.js UI)

## Context

Citation markers (`[source:<id>]`, `[note:<id>]`, `[source_insight:<id>]`, plus
the `insight:` alias some models emit) were converted by string pre-processing
in two call sites only: `components/sources/ChatPanel.tsx` and
`components/search/StreamingResponse.tsx`. Both rewrite the raw markdown before
it is parsed, so they re-derive bracket context with heuristics, and every other
markdown surface — note preview, insight dialog — kept showing the raw marker.

## Decision

Citation rendering lives in one remark plugin
(`frontend/src/lib/utils/remark-citations.ts`), registered in
`MarkdownRenderer` and in the editor's `PREVIEW_OPTIONS`. It rewrites mdast
**text nodes only** — never code, inline code, raw HTML or an existing link
label — into `#ref-<type>-<id>` links, the href format the link components
already parse. A surface decides what a click does via an optional
`onReferenceClick`; without one, a citation renders as an inert compact marker
instead of a dead anchor. Plain-text surfaces use `compactReferenceMarkers()`,
built on the same splitter, so preview and note card never disagree.

## Alternatives considered

- **Call the existing converters in the note preview.** Smallest diff, but every new surface has to remember to wire it up, and the string pass keeps guessing bracket context on text the parser has already tokenised.
- **Rewrite in rehype, after sanitizing.** `rehypeSanitize` would then have to be widened to keep the generated attributes — the opposite of its job.
- **Leave the note preview plain text.** Loses the information in the surface where a model's answer is actually read; triage on #1647 asked for clickable citations there.

## Consequences

- One citation syntax for every surface that renders through `MarkdownRenderer` or the editor preview; a new surface inherits it by using `MarkdownRenderer`.
- A bare `source:abc123` in prose becomes a citation, but only at a word boundary (`resource:42` stays prose). Literal marker text has to be written as inline code.
- The chat's numbered citations and its `References:` list (`convertReferencesToCompactMarkdown()`) and the Ask/Search answer links (`convertReferencesToMarkdownLinks()`) stay on the string pre-processing path: numbering is document-level state, not a per-node rewrite. Unifying them, and jumping to the cited passage (#294), are follow-ups.
- The links survive `rehypeSanitize` (asserted in `markdown-editor.test.tsx`), and the compact label is localized through the existing `common.source` / `common.note` / `common.insight` keys.
