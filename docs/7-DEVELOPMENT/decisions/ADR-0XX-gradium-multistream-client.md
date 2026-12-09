# ADR-0XX: The Gradium multistream client lives in this repository

- **Status**: Accepted
- **Date**: 2026-12
- **Related**: [ADR-002](ADR-002-external-libraries.md), [PDR-0XX](PDR-0XX-gradium-multistream-podcasts.md)

## Context

ADR-002 sends all model access through Esperanto and podcast audio through podcast-creator. Neither can express multistream. Esperanto's text-to-speech interface is one text in one voice per call, and podcast-creator's graph is hard-wired to voice each turn separately and then join the clips. Multistream needs one streaming WebSocket session carrying the whole script, with a speaker index on every line.

## Decision

A scoped exception to ADR-002:

- `open_notebook/ai/gradium.py` implements the multistream protocol client (setup, streaming, error and capacity handling, markup escaping).
- `open_notebook/podcasts/multistream.py` runs podcast-creator's own outline and transcript nodes, then voices the transcript in one session in place of podcast-creator's per-turn audio and concatenation.
- `gradium` is registered in the provider registry for credentials, discovery and tests, but is never built through `AIFactory`. The credential test, model test and discovery are bespoke.

The exception covers this protocol only. Once podcast-creator offers a whole-dialogue audio hook, the session code should move there.

## Alternatives considered

- **Add a dialogue hook to podcast-creator first**: the right long-term home, but it would tie evaluating a beta to a library release.
- **An Esperanto provider**: the interface doesn't fit. A per-turn call can't carry the conversation.
- **Copy podcast-creator's `create_podcast` graph**: more duplicated code than calling its nodes directly.

## Consequences

- Depends on `podcast_creator.nodes`, which is not part of the library's exported API. `tests/test_podcast_multistream.py` drives the real nodes, so drift fails a test rather than an episode.
- `websockets` and `imageio-ffmpeg` become direct dependencies.
- Protocol changes in the beta need edits here, not an Esperanto bump.
- The WebSocket goes through the same address vetting as other outbound calls to configurable URLs (`prepare_pinned_http_target`): it connects to the resolved, vetted IP, which also makes `websockets` refuse cross-origin redirects that would carry the API key.
