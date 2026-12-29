---
id: D-011
title: "Color carries meaning, from one set of tokens"
status: active
---

# D-011: Color carries meaning, from one set of tokens

## Context

Colors were chosen component by component, each with its own dark version. They were inconsistent, meant nothing, and changing them meant touching dozens of files. The visual identity was then designed with the community ([#1202](https://github.com/lfnovo/open-notebook/discussions/1202)).

## Decision

The visual identity is one set of named tokens, and a component uses a token by its meaning, never a raw color. A meaning has one color everywhere: the color of actions, the voice of the assistant, destruction, warning, each type of content. Red is only for what destroys or is broken. Light and dark themes come from the same tokens, so a component never handles the theme.

## Alternatives considered

- **Colors in each component.** The situation that led here.
- **A theming library.** A dependency at run time for what the styling tool already does.
- **A full design system, published separately.** Too much for one application: a page with every token and component is enough to review a change.

## Consequences

- A new theme or rebrand is an edit of the tokens.
- A new meaning needs a new token, not the nearest color.
