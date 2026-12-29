---
id: D-016
title: "A citation reads the same wherever a text is shown"
status: active
---

# D-016: A citation reads the same wherever a text is shown

## Context

Answers cite sources, notes and insights with a marker in the text. Two screens turned it into a link, each in its own way, and the others showed the raw marker, a note saved from an answer included ([#1647](https://github.com/lfnovo/open-notebook/issues/1647)).

## Decision

One syntax, understood by every surface that shows an answer, a note or an insight. The text of a source is shown as it is. A citation appears as a short label in the language of the user. It is a link where the surface can open the item, and plain where it cannot, never a dead link. What is written as code, or already is a link, is left as it is.

## Alternatives considered

- **Convert the text in each screen.** The next screen forgets.
- **Leave it raw outside chat.** The answer loses its sources where it is kept.

## Consequences

- A new surface gets citations by showing text the common way.
- To write a marker literally, write it as code.
