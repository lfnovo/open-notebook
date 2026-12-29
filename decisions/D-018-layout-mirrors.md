---
id: D-018
title: "A layout follows the reading direction, and left-to-right stays as it is"
status: active
refines: [D-017]
---

# D-018: A layout follows the reading direction, and left-to-right stays as it is

## Context

A page that knows its direction ([D-017](D-017-language-sets-direction.md)) still looks wrong if margins, alignment and arrows are fixed to the left or to the right ([#1432](https://github.com/lfnovo/open-notebook/pull/1432)).

## Decision

Layouts are written in terms of start and end, not left and right, so that one version serves both directions. What points along the reading, such as back, forward and send, turns with it. What does not depend on reading stays put. Supporting a right-to-left language never changes a left-to-right screen.

## Alternatives considered

- **A second set of styles for right-to-left.** Two to keep in step everywhere.
- **Mirror the whole page.** It mirrors text, images and video too.

## Consequences

- Changing the language needs no reload.
- A component that only works in physical positions is adjusted by hand.
