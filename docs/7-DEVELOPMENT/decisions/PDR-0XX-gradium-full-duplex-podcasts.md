# PDR-0XX: Podcasts can be voiced by Gradium Full-Duplex TTS, a provider-exclusive capability

- **Status**: Accepted
- **Date**: 2026-12
- **Related**: [PDR-002](PDR-002-provider-agnostic-core.md), [ADR-0XX](ADR-0XX-gradium-full-duplex-podcast-audio.md)

## Context

Podcasts are voiced one turn at a time: each line is a separate TTS call and the clips are joined with a fixed gap. The speakers never hear each other, so there are no reactions or overlaps, and every turn sounds read in isolation. Gradium's Full-Duplex TTS voices the whole conversation in one session, with each speaker hearing the others. No other supported provider offers this, so under PDR-002 adopting it needs a product decision.

## Decision

Support Gradium Full-Duplex TTS as an opt-in podcast voice. It is selected the usual way, by choosing Gradium's `full-duplex-tts` model as a speaker profile's voice model (or as the default text-to-speech model).

- **Scope**: podcast audio. Gradium is also an ordinary provider (one-voice text-to-speech, speech-to-text) through Esperanto; only Full-Duplex TTS takes the one-session path.
- **Limits**: two or three speakers, and no per-speaker voice models, since one session voices everyone. Both are checked before generation spends any LLM calls, and also on save when the profile selects Gradium itself.
- **Fallback**: every other voice model keeps the per-turn path, unchanged. Nothing in the default setup depends on Gradium.
- **Why the exclusivity is worth it**: in a podcast, conversational realism is the product. Users who don't pick Gradium lose nothing.

## Alternatives considered

- **Wait for a provider-neutral dialogue TTS interface**: no other provider exposes one, so this would mean waiting indefinitely.
- **Gradium's one-voice model per turn only**: supported too, but it reads each line in isolation like every other provider, which is the problem this decision addresses.

## Consequences

- The integration depends on one provider's dialogue API; a change there may need updates outside the release cadence.
- A failed session fails the whole episode: there are no per-clip fallbacks. The outline and transcript are kept.
- Episode length is bounded by Gradium's per-plan session limit (3 minutes on Free up to 60 minutes on L).
- The episode profile's gap between turns has no effect, because the model times its own turns.
- Square brackets and asterisks in transcripts are replaced, since Gradium parses them as markup. Prompting the transcript model to emit Gradium's emotion and backchannel markup is a possible follow-up.
