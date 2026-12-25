---
id: D-008
title: "Search and Ask cover everything unless the user narrows them"
status: active
---

# D-008: Search and Ask cover everything unless the user narrows them

## Context

Search and Ask always used the whole knowledge base. The API accepted a notebook and ignored it, and users asked for the limit both there ([#574](https://github.com/lfnovo/open-notebook/issues/574)) and on the screen ([#87](https://github.com/lfnovo/open-notebook/issues/87)). A larger design for retrieval is under discussion ([#1315](https://github.com/lfnovo/open-notebook/discussions/1315)).

## Decision

A search may be limited to one or more notebooks. With no limit it covers the whole knowledge base. The limit applies equally to text search, vector search and every step of Ask, and it is applied while searching, so it never costs results. A source or a note belongs to the search when it is in any of the chosen notebooks, and what comes from a source, such as its insights, follows it.

A notebook that does not exist is an error, never an empty result.

## Alternatives considered

- **Wait for the larger design.** The need was years old, and that design can use the same limit.
- **Filter the results afterwards.** The best matches of other notebooks would use up the limit of results.
- **An index per notebook.** A change of storage to solve a filter.

## Consequences

- Another way to narrow a search extends this one instead of adding an engine.
