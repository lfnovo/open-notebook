# ADR-018: Layouts mirror through logical utilities and the direction context

- **Status**: Accepted
- **Date**: 2026-12
- **Related**: [ADR-017](ADR-017-document-language-direction.md), discussion [#1338](https://github.com/lfnovo/open-notebook/discussions/1338), [PR #1432](https://github.com/lfnovo/open-notebook/pull/1432)

## Context

ADR-017 gives every route a document direction and a Radix direction context. That alone does not mirror the layout: components written with physical Tailwind utilities (`ml-2`, `border-l`, `text-left`, `right-3`) stay left-to-right, arrows and chevrons keep pointing the same way, and a few libraries (Sonner, Radix Progress, tooltip and menu `side`) take direction as a prop or work in physical coordinates.

## Decision

- **Logical utilities only.** Spacing, borders, alignment and offsets use `ms-`/`me-`, `ps-`/`pe-`, `border-s`/`border-e`, `text-start`/`text-end`, `start-`/`end-`. `src/lib/logical-classes.test.ts` fails when a physical one appears in the source. Physical classes stay only where they don't depend on direction (the dialog's `left-[50%]` centering, Radix `data-[side=…]` animations).
- **One source of direction in JS.** A component that needs the direction calls `useDirection()` from `@radix-ui/react-direction`. No reading `document.dir`, no deriving it from the language. `I18nProvider` is the one exception: it derives the direction from the resolved language, because it is what feeds the context.
- **Icons that point along the reading direction** come from `components/ui/directional-icons.tsx` (`ChevronStart`/`ChevronEnd`, `ArrowStart`/`ArrowEnd`, `SendDirectional`, `AlignStart`).
- **Physical APIs are flipped by hand**: the sidebar and collapsed-column tooltips and the collapsed Create menu choose their `side` from the direction, `Progress` fills from the start edge, and the toaster receives `dir`.
- A left-to-right layout must not change: every swap is the logical twin of the class it replaces.

## Alternatives considered

- `rtl:` variants next to the physical classes: two classes to keep in step at every call site.
- Flipping the whole page with a CSS transform: mirrors text, images and media too.
- Reloading the page on a language switch: loses in-progress state such as a chat.

## Consequences

- A right-to-left language gets a mirrored layout without per-language code, and switching language needs no reload.
- New components must use logical utilities; the guard test catches class strings, not inline styles or third-party components.
- Still open: isolating mixed-direction user content (`dir="auto"` on messages, titles and citations), toast position, and fonts for non-Latin scripts.
