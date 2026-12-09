# PDR-0XX: Podcasts can be voiced by Gradium multistream, a provider-exclusive capability

- **Status**: Accepted
- **Date**: 2026-12
- **Related**: [PDR-002](PDR-002-provider-agnostic-core.md), [ADR-0XX](ADR-0XX-gradium-multistream-client.md)

## Context

Podcasts are voiced one turn at a time: each line is a separate TTS call and the clips are joined with a fixed gap. The speakers never hear each other, so there are no reactions or overlaps, and every turn sounds read in isolation. Gradium's multistream TTS (private beta) voices the whole conversation in one session, with each speaker hearing the others. No other supported provider offers this, so under PDR-002 adopting it needs a product decision.

## Decision

Support Gradium multistream as an opt-in podcast voice. It is selected the usual way, by choosing a Gradium voice model for a speaker profile (or as the default text-to-speech model).

- **Scope**: podcast audio only. Gradium is not offered as a general text-to-speech provider.
- **Limits**: at most three speakers, and no per-speaker voice models, since one session voices everyone. Both are checked before generation spends any LLM calls, and also on save when the profile selects Gradium itself.
- **Fallback**: every other voice model keeps the per-turn path, unchanged. Nothing in the default setup depends on Gradium.
- **Why the exclusivity is worth it**: in a podcast, conversational realism is the product. Users who don't pick Gradium lose nothing.

## Alternatives considered

- **Wait for a provider-neutral dialogue TTS interface**: no other provider exposes one, so this would mean waiting indefinitely.
- **Gradium as a per-turn provider**: gains nothing over the providers already supported, and needs an Esperanto provider.

## Consequences

- The API is a beta and may change; the integration may need updates outside the release cadence.
- A failed session fails the whole episode: there are no per-clip fallbacks. The outline and transcript are kept.
- Episode length is bounded by Gradium's session limit (3000 s on most paid plans).
- The episode profile's gap between turns has no effect, because the model times its own turns.
- Square brackets and asterisks in transcripts are replaced, since Gradium parses them as markup. Prompting the transcript model to emit Gradium's emotion and backchannel markup is a possible follow-up.
