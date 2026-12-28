# ADR-017: Apply UI language and direction to the root document

- **Status**: Accepted
- **Date**: 2026-12
- **Related**: discussion [#1338](https://github.com/lfnovo/open-notebook/discussions/1338), [PR #1277](https://github.com/lfnovo/open-notebook/pull/1277), [PR #1367](https://github.com/lfnovo/open-notebook/pull/1367)

## Context

Right-to-left languages (Arabic, Persian, Hebrew) need `dir="rtl"` on every route, including when a saved language is restored without visiting Settings. The language preference lives in localStorage, which the server cannot read, and Radix components take direction from React context, not from the document.

## Decision

- `I18nProvider` owns `html.lang` and `html.dir`. It sets them in a layout effect from i18next's **resolved** language (so a fallback to English is LTR) and passes the same direction to Radix `DirectionProvider`.
- One helper, `languageToDirection` in `src/lib/language-resolution.ts`, maps a language to its direction. Components read direction from the Radix context, never from the language code.
- A small inline script in the root layout applies the saved or browser preference before hydration. It embeds `resolveLanguage` and `languageToDirection` by source, so both must stay self-contained.
- `resolveLanguage` is also the browser detector's rule: it ignores extension subtags, maps Chinese script tags to the two registered variants, and maps a language with a single registered variant to it whatever the region (`fr-CA` → `fr-FR`, `pt-PT` → `pt-BR`). A preference with no match, or an ambiguous one (`zh-HK`), is skipped: the saved language is tried first, then each entry of the browser's language list in order, and English is used when none fits.
- The provider renders nothing on the server and on the first client pass, then mounts its children once the language is known.

## Alternatives considered

- Hidden children during hydration (the previous approach): they still render in the wrong language and direction, and can mismatch.
- Setting direction in Settings or per page: leaves gaps on navigation and reload.
- A cookie read by the server: a new persistence and rendering contract for a preference that is local today.

## Consequences

- Every route and every Radix control or portal gets the same direction, before first paint.
- The server HTML of every route carries no page content, not only no translated text: the provider renders nothing until hydration, so the page is blank until the client bundle runs. The previous hidden-children approach shipped that markup.
- A change to detection order, fallback or locale resolution must keep the head script and its parity tests (`language-script.test.ts`) in step.
- Mirroring the layout itself (spacing, icons, positioned components) is a separate decision.
