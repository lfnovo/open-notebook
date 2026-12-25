---
id: D-012
title: "A provider's address changes only where the provider declares it"
status: active
---

# D-012: A provider's address changes only where the provider declares it

## Context

Some providers serve the same API from regional addresses, with keys that only work in their region ([#1409](https://github.com/lfnovo/open-notebook/issues/1409), [#1438](https://github.com/lfnovo/open-notebook/issues/1438)). Applying any address found in a credential to every provider was tried, and it changed the results of providers whose own address carries parameters.

## Decision

Whether a provider accepts another address is declared once, with everything else that describes the provider. Where it is declared, the address given by the user, in a credential or in the environment, is used for every operation, listing the models included. Where it is not, the models are listed from the provider's own address.

An address set through the product is checked each time before the server calls it. Private addresses are allowed, because that is where local models live.

## Alternatives considered

- **Accept another address for every provider.** It silently breaks the ones with a special address.
- **Only in the form of the credential.** Installations configured by environment would stay on the global address.

## Consequences

- Supporting a region is one declaration.
- An address set for a provider that does not declare it may work in a call and be ignored in the list of models: declare it.
