---
id: D-014
title: "Without a password, only pages from the same host can read the API"
status: active
---

# D-014: Without a password, only pages from the same host can read the API

## Context

The password is optional, because one person on their own machine should not need one. With no password and every origin allowed, any web page open in the user's browser could read the notebooks, even with the ports closed to the network. The interface is itself another origin, often opened from another machine, so allowing only this machine would break most installations.

## Decision

With no password and no allowed origins set by the operator, the browser may read the API only from pages of this machine or of the same host name the API was called by. With a password, any origin may. What the operator sets always wins, "any origin" included. The installation with no configuration keeps working, from this machine, the local network or a server.

## Alternatives considered

- **Require a password.** It breaks the first run, which is the main use.
- **Allow only this machine.** It breaks the interface opened from another one.
- **Publish the ports only on this machine.** It protects from the network, not from pages in the user's browser.
- **Allow everything and document it.** The attack needs no mistake from the user.

## Consequences

- With the interface and the API on different host names, the operator sets a password or lists the origin.
- This limits what another page can read, and is not authentication. It stops neither a request whose answer the page does not need, nor a site that makes its own name point to the API. Beyond one person on their own machine, the protection is the password.
