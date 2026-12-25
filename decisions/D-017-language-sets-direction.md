---
id: D-017
title: "The language sets the direction of the whole page before it is seen"
status: active
---

# D-017: The language sets the direction of the whole page before it is seen

## Context

Arabic, Persian and Hebrew are read from right to left. The language is a preference kept in the browser, which the server cannot read, and setting it page by page left pages in the wrong language or direction after a reload ([#1338](https://github.com/lfnovo/open-notebook/discussions/1338)).

## Decision

The language in use sets the language and the direction of the whole document, on every page, before anything is shown. It is the one the user chose; otherwise the first of the browser's languages that is available; otherwise English. A regional variant uses the one available when there is a single choice, and an ambiguous one is skipped.

The direction is decided in one place. Components read it from there and never derive it from the language.

## Alternatives considered

- **Set it in Settings or in each page.** Navigation and reload leave gaps.
- **A cookie the server reads.** A new kind of storage for a preference that is local.

## Consequences

- The page is blank until the interface has loaded, instead of showing the wrong language.
- Adding a right-to-left language needs no layout work of its own.
