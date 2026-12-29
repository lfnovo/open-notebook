---
id: D-003
title: "The web interface is one client of the REST API"
status: active
---

# D-003: The web interface is one client of the REST API

## Context

The first interface was built with Streamlit, in the same process as the logic. Nothing outside it could use the product, and the API was whatever the screen needed.

## Decision

Everything a user can do in the web interface can be done through the REST API, by any client, with the same result. Rules and data access live behind the API. The interface holds presentation and nothing the API lacks.

## Alternatives considered

- **Stay on Streamlit.** No migration, and no API worth integrating with.
- **Pages rendered by the server.** One stack fewer, but poor for chat and streaming.

## Consequences

- Integrations and agents are possible without work of their own ([#878](https://github.com/lfnovo/open-notebook/issues/878)).
- A feature that exists only in the frontend is unfinished.
- There are two stacks to build and to contribute to.
