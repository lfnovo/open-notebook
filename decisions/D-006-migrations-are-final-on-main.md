---
id: D-006
title: "A database migration is final once it reaches main"
status: active
---

# D-006: A database migration is final once it reaches main

## Context

Several issues in one release can each need a schema change, and it is tempting to merge them into one migration before the release. But the development image is published on every push to main and applies migrations when it starts, so a migration is released the moment it lands ([#1085](https://github.com/lfnovo/open-notebook/issues/1085)).

## Decision

A migration that reached main is never edited, renumbered or merged into another. A correction is a new migration. Each one travels in the pull request that needs it, with the way back, and takes the next number in the order of merge. When two open pull requests change the same table, their migrations are agreed before the first one merges, not after.

## Alternatives considered

- **One migration per release.** It breaks every installation of the development image that already applied the separate ones.
- **Hold migrations in a release branch.** The same problem, and finished features wait for the release.

## Consequences

- A release may contain several small migrations. Users never see the count.
- "Migration 21 broke it" points at one pull request.
