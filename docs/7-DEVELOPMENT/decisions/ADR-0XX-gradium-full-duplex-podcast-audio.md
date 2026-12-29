# ADR-0XX: Gradium Full-Duplex TTS podcasts bypass podcast-creator's per-turn audio

- **Status**: Accepted
- **Date**: 2026-12
- **Related**: [ADR-002](ADR-002-external-libraries.md), [PDR-0XX](PDR-0XX-gradium-full-duplex-podcasts.md)

## Context

ADR-002 sends all model access through Esperanto and podcast audio through podcast-creator. Esperanto supports Gradium (speech-to-text, one-voice text-to-speech, and multi-speaker dialogue through `generate_multi_speaker_speech`, the same call shape as ElevenLabs text-to-dialogue). podcast-creator, however, is hard-wired to voice each turn with a separate text-to-speech call and then join the clips. Full-Duplex TTS only works when the whole conversation is one session.

## Decision

A scoped exception to ADR-002, for podcast audio only:

- When the voice model is Gradium Full-Duplex TTS, `open_notebook/podcasts/full_duplex.py` runs podcast-creator's own outline and transcript nodes, then voices the transcript with one Esperanto `agenerate_multi_speaker_speech` call in place of podcast-creator's per-turn audio and concatenation.
- All Gradium protocol code stays in Esperanto. Open Notebook adds what is specific to it: the speaker rules, escaping the LLM-written transcript, the key/base-URL pairing, and MP3 encoding.
- Gradium's one-voice model and its speech-to-text go through the usual paths (per-turn podcasts, content-core transcription) with no special code.

Once podcast-creator can hand a whole dialogue to a multi-speaker TTS call, this path should move there.

## Alternatives considered

- **A Full-Duplex TTS client in this repository**: the first version did this. Esperanto can express the call, so the protocol belongs there, tested once for every user.
- **Add a dialogue hook to podcast-creator first**: the right long-term home, but it ties the feature to another library release.
- **Copy podcast-creator's `create_podcast` graph**: more duplicated code than calling its nodes directly.

## Consequences

- Depends on `podcast_creator.nodes`, which is not part of the library's exported API. `tests/test_podcast_full_duplex.py` drives the real nodes, so drift fails a test rather than an episode.
- Requires the Esperanto release that adds Gradium, with its `gradium` extra (websockets).
- The dialogue's audio is returned whole by Esperanto (WAV, in memory) before MP3 encoding: about 350 MB for an hour.
- The base URL is re-validated right before the session, like every other configurable endpoint; Esperanto refuses cross-origin redirects on the WebSocket.
