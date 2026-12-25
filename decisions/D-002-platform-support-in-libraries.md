---
id: D-002
title: "Support for providers and formats lives in external libraries"
status: active
---

# D-002: Support for providers and formats lives in external libraries

## Context

The value here is the knowledge layer: organizing, understanding and generating from research. Delivering it takes two areas of heavy code that change all the time, AI provider APIs and content extraction, and they would absorb the maintenance of the product.

## Decision

A capability that is about supporting a platform or a media format, and needs heavy integration code, goes into a focused library outside this repository. Models are reached through [Esperanto](https://github.com/lfnovo/esperanto), content is extracted by [Content Core](https://github.com/lfnovo/content-core), and podcasts are produced by [Podcast Creator](https://github.com/lfnovo/podcast-creator). This repository does not call a provider's SDK, and does not extract the content of a file or page, by itself.

## Alternatives considered

- **Integrations in this repository.** Every new provider or format becomes a change that crosses the whole product.
- **The provider classes of LangChain.** Each call site inherits the packages and quirks of each provider, in a library we do not control.
- **One provider, plus compatible endpoints.** The simplest, and it locks users in and leaves local models out.

## Consequences

- A new provider or format starts upstream. Here it is only declared and connected.
- A bug may span two repositories, and its fix ships when the library does.
