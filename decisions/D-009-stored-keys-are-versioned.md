---
id: D-009
title: "Stored keys are encrypted in a versioned format"
status: active
---

# D-009: Stored keys are encrypted in a versioned format

## Context

The API keys of the providers are kept in the database, encrypted with a key derived from a passphrase of the operator. The first derivation was fast, which makes a weak passphrase cheap to guess, and there was no way to move to a better one ([#1317](https://github.com/lfnovo/open-notebook/issues/1317)).

## Decision

Provider keys are stored only encrypted, under a key that is slow to derive from the passphrase. Without a passphrase they are not stored at all. Each new value says which format it is in:

- a new version still reads the older values, which do not say theirs;
- a value that states its format and cannot be decrypted is an error, never handed over as if it were the key;
- moving old values to the new format is an explicit step of the operator. It can be repeated, and it leaves alone what it cannot decrypt.

## Alternatives considered

- **A memory-hard derivation.** Stronger, with a new dependency for little gain over a good passphrase.
- **Upgrade a value when it is saved or read.** Keys are saved once, so most would never move; and a read should not write.

## Consequences

- An older version cannot read the new format: going back needs a backup of the database.
- Changing the passphrase loses the stored keys. Rotation does not exist yet.
