---
id: D-015
title: "A streamed answer leaves the same history as a complete one"
status: active
---

# D-015: A streamed answer leaves the same history as a complete one

## Context

An answer used to arrive all at once, and stopping it did not stop the provider. The first attempt at streaming had its own copy of the prompt, of the error handling and of the storage, and would have drifted from the other path ([#1412](https://github.com/lfnovo/open-notebook/issues/1412)).

## Decision

Streaming changes how an answer arrives, not what it is. Both forms run the same generation and leave the same history. A turn that ends early has a defined end too:

- stopped or out of time: the question stays, with whatever was already written;
- failed: what was already written stays; if there was nothing, the question goes too, so that trying again does not repeat it.

Stopping also stops the provider, and turns of one conversation run one at a time.

## Alternatives considered

- **Stream outside the generation used by the complete answer.** Two versions of every rule.
- **Ask repeatedly until the answer is ready.** Nothing to read meanwhile.
- **A separate call to cancel.** Slower than closing the connection, and more API.

## Consequences

- A change to how an answer is generated reaches both forms.
- The order of the turns is kept by the single process of the API. Running several needs another way to keep it.
- The interface shows the stored answer at the end, which may differ slightly from what it streamed.
