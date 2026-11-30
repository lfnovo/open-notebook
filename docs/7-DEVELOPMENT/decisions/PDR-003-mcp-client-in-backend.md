# PDR-003: The web research client lives in the backend, against a self-hosted orchestrator, never upstream

- **Status**: Accepted
- **Date**: 2026-11
- **Related**: [ADR-004 background workers](ADR-004-background-workers.md), [Deep Research spec](../deep-research-spec.md), [Deep Research plan](../deep-research-plan.md)

## Context

Web research (deep research) needs an MCP server ("mcp-orchestrator") exposing `searxng_search` and two web scrapers over Streamable HTTP, with `Mcp-Session-Id` sessions and bearer auth. The orchestrator is a separate deployment, not a package or service of this repo, and its answers are Markdown rendered by the orchestrator's tools.

## Decision

1. **One MCP client, in the backend.** `open_notebook/mcp_client.py` is the single adapter to the orchestrator; commands and UI never speak MCP directly. Session handling, auth, wire parsing and typed errors stay in one place.
2. **Research work runs as asynchronous background commands.** `research_search` and `research_import` are `surreal-commands` jobs (per ADR-004), never web-request-side effects. The search command caps its scrape fan-out with a semaphore, so one notebook's query cannot open unbounded concurrent fetches.
3. **The orchestrator is self-hosted and reached by configuration only.** `MCP_ORCHESTRATOR_URL` and `MCP_ORCHESTRATOR_KEY` come from the environment with no defaults; no secret or hostname is hardcoded. CI never calls a live deployment: the integration test stays skipped unless the variables are present.
4. **No PR upstream.** The orchestrator stays a standalone deployment outside `lfnovo/open-notebook`. This repo ships the client, the commands and the docs; deployment-specific integration is not proposed upstream.

## Alternatives considered

- **Call the orchestrator from the frontend**: would put credentials and web fetching in the browser and split wire parsing across layers.
- **Embed the orchestrator in this repo**: couples a separate deployment's lifecycle and secrets to our repo, and invites the upstream contribution we deliberately avoid.

## Consequences

- Orchestrator API drift is caught by the opt-in integration test (`tests/integration/`) plus unit tests replaying recorded wire payloads.
- Without a reachable deployment, research commands fail with typed errors, jobs retry, and the UI never hangs mid-flow.
- The Markdown responses stay behind the client's parsers and the untrusted-content fence; nothing from the orchestrator is executed or rendered raw.
