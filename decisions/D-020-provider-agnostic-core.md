---
id: D-020
title: "Features work across providers; an exclusive one is a decision"
status: active
pairs_with: [D-002]
---

# D-020: Features work across providers; an exclusive one is a decision

## Context

Users choose their AI, fully local models included. The price is not adopting at once what only one provider offers. "Portable" must not become "never", and must not erode one convenient feature at a time.

## Decision

A feature works with any provider that offers the kind of model it needs. A capability that depends on one provider is allowed, and it is a decision of its own, written before the code, that says what the others do instead and why it is worth it.

## Alternatives considered

- **Never.** It gives up real capabilities.
- **Case by case, unrecorded.** Dependence on one provider arrives without anyone choosing it.

## Consequences

- "Does this only work with one provider?" is a question for a decision, not for the implementation.
- New features of a provider arrive later here, on purpose.
