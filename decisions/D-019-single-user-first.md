---
id: D-019
title: "Single user for now, without closing the door to more"
status: active
pairs_with: [D-014]
---

# D-019: Single user for now, without closing the door to more

## Context

Support for several users is asked for often ([#712](https://github.com/lfnovo/open-notebook/issues/712)). It would be a deep redesign, and what it should mean in a private, self-hosted tool is still open. Meanwhile each feature can add one more assumption that there is a single user.

## Decision

Open Notebook is for a single user. A new feature still does not rule out several when the neutral choice costs the same: data that could have an owner, access that could have more than one identity, preferences that could belong to a person.

This is not a commitment to support several users. A new decision will replace this one when the question in [#712](https://github.com/lfnovo/open-notebook/issues/712) is settled.

## Alternatives considered

- **Decide now.** The core is still settling, and a team and a hosted service need different designs.
- **Ignore it until then.** The cheapest today, and every assumption becomes a migration.

## Consequences

- A review asks whether the change rules out several users.
