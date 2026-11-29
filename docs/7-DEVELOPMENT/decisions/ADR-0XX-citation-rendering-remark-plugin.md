# ADR-0XX: Citations render through one remark plugin, not per-surface string pre-processing

- **Status**: Accepted
- **Date**: 2026-11
- **Related**: #1647, ADR-003 (Next.js UI)

## Context

An answer's `[source:<id>]` / `[note:<id>]` markers were converted to clickable
citations by string pre-processing in exactly two call sites: `ChatPanel.tsx`
(`AIMessageContent`, via `convertReferencesToCompactMarkdown()`) and
`search/StreamingResponse.tsx` (via `convertReferencesToMarkdownLinks()`). Both
rewrite the raw markdown *before* it is parsed, so they have to re-derive
bracket context with heuristics and every other markdown surface — note
preview, source insight — keeps showing the raw marker. A note saved from a
chat answer therefore renders its citations as literal `[source:abc123]` text
(#1647), even though chat renders the same string as a link.

## Decision

Citation rendering lives in one remark plugin,
`frontend/src/lib/utils/remark-citations.ts`, registered in `MarkdownRenderer`
and in the note editor's `PREVIEW_OPTIONS`. It rewrites mdast **text nodes
only** — never code, inline code, raw HTML or the label of an existing link —
into links to `#ref-<type>-<id>`, the href format the existing link components
already parse. What a click does stays with the surface: `MarkdownRenderer`
takes an optional `onReferenceClick` (the note editor and the insight dialog
pass the modal manager), and a surface without a handler renders the citation
as an inert compact marker (`[source]`, `[note]`, `[insight]`) instead of an
anchor to a non-existent `#ref-…` target. Plain-text surfaces (the note card
preview) use `compactReferenceMarkers()`, which is built on the same splitter,
so preview and rendered note can never disagree about what counts as a
citation.

## Alternatives considered

- **Call the existing converters in the note preview.** Smallest diff, but it
  does not generalise: every new markdown surface has to remember to wire it
  up, and the string pass keeps guessing bracket context on text that the
  markdown parser has already tokenised.
- **Rewrite in rehype, after sanitizing.** Then `rehypeSanitize` would have to
  be widened to keep the generated attributes — the opposite of the sanitize
  schema's job — and the plugin would work on merged HTML text nodes instead of
  the parsed markdown.
- **Leave the note preview plain text and only strip the marker.** Cheapest,
  but it loses the information in the surface where a model's answer is
  actually read; triage on #1647 asked for clickable citations in the preview.

## Consequences

- Every markdown surface shares one citation syntax; a new surface inherits it
  by using `MarkdownRenderer` (`frontend/src/components/ui/markdown-renderer.tsx`).
- The rewrite happens in the remark phase, so the `#ref-…` hrefs are created
  before `rehypeSanitize` runs and survive the default schema as ordinary
  relative URLs. No sanitize exception is needed; a test in
  `markdown-editor.test.tsx` renders through the real preview pipeline and
  asserts the href, so a future schema change that drops relative links fails
  CI instead of silently turning citations into text.
- A bare `source:abc123` in prose becomes a citation on every markdown surface.
  Literal text of that shape has to be written as inline code or escaped.
- The chat's numbered citations and its `References:` list stay on the
  pre-processing path for now: numbering is document-level state, not a
  per-node rewrite. Unifying them is a follow-up, as is jumping to the cited
  passage (#294).
- The compact marker label is the reference type as written in the markdown
  (`source`, `note`, `insight`), i.e. data from the marker, not a localized UI
  string. Localizing it would mean resolving the label in the link component
  instead of in the AST that the plugin produces.
- A marker with emphasis inside the brackets (`[**source:abc**]`) keeps its
  brackets as literal text but still becomes a clickable citation, because the
  markdown parser splits it into separate nodes before the plugin runs.
