# Deep Research — Implementation Plan

Companion to [deep-research-spec.md](deep-research-spec.md). Four phases, one PR each, mergeable in order. Each PR is self-contained: it must build, pass its gate, and leave `main` working on its own.

## Files to touch / create (one line each)

Backend:

- `open_notebook/mcp_client.py` — **new.** Streamable-HTTP MCP client (`initialize` / session id / `tools/call`), Markdown parsing for `searxng_search` and the `web_scraper`/`browser_scraper` envelope, typed errors. Single owner of all MCP traffic.
- `open_notebook/config.py` — add `MCP_ORCHESTRATOR_URL` and `MCP_ORCHESTRATOR_KEY` env reads (module-constant style, matching the existing file).
- `open_notebook/domain/notebook.py` (or a new `open_notebook/domain/research.py`) — add `ResearchCandidate(ObjectModel)`.
- `open_notebook/database/migrations/N.surrealql` + `N_down.surrealql` — define `research_candidate` (SCHEMAFULL) and its rollback.
- `open_notebook/database/async_migrate.py` — register both files in `AsyncMigrationManager.__init__` (hand-listed).
- `commands/research_commands.py` — **new.** `@command` functions `research_search` and `research_import` plus their `CommandInput`/`CommandOutput`.
- `commands/__init__.py` — import the new command module so the worker registers it.
- `api/routers/research.py` — **new.** `POST /api/research/search`, `POST /api/research/import`, `GET /api/research/candidates/{job_id}`.
- `api/main.py` — register the router with `prefix="/api"`.
- `api/models.py` — request/response schemas (`ResearchSearchRequest`, `ResearchImportRequest`, `ResearchCandidateResponse`, …).

Frontend (Phase 3 only):

- `frontend/src/lib/types/api.ts` (or a `research.ts`) — TypeScript interfaces.
- `frontend/src/lib/api/research.ts` — `apiClient` methods.
- `frontend/src/lib/hooks/use-research.ts` — TanStack Query hook (submit search, poll, import).
- `frontend/src/components/research/` — search box + candidate picker components.
- `frontend/src/app/…` — the notebook entry point wiring the hook.
- `frontend/src/lib/locales/<code>/index.ts` (all 14) — new i18n keys.

Docs (Phase 4):

- `docs/7-DEVELOPMENT/index.md` — register the two docs in the Reference table.
- `CHANGELOG.md` — `### Added` entry under `[Unreleased]`.
- `docs/7-DEVELOPMENT/decisions/PDR-0XX-mcp-client-in-backend.md` — half-page PDR capturing the "MCP client in the backend, async command, self-hosted server, no upstream PR" decisions (written in the same PR per the decision-record rule).

## Phases

### Phase 1 — MCP client (PR 1)

- `open_notebook/mcp_client.py` + config env vars.
- No endpoint, no DB change. A vertical slice that can be exercised from a test and a REPL.
- Tests: unit, with a fake HTTP transport (`httpx.MockTransport` or `respx`) replaying recorded MCP responses — assert session-id replay, auth header, Markdown parsing (title/url/snippet from `searxng_search`; title/text from the scrapers), timeout, 401, and fence handling. No network.
- Gate: `uv run pytest tests/` and `uv run ruff check .` (+ mypy).

### Phase 2 — Backend search + import (PR 2)

- Domain model, migration, both commands, the router, `api/models.py`.
- Candidate dedupe reuses `normalize_source_url` / `find_duplicate_sources`; import reuses `Source`, `Asset`, `add_to_notebook`, `vectorize`.
- Tests:
  - unit for both commands with a **fake `McpClient`** (monkeypatched) — search→candidates, import→sources, dedupe, empty-fetch refusal;
  - API tests with `TestClient` for the three endpoints (status codes, validation, typed errors);
  - a migration test that runs against a database with existing data (per the migration playbook).
- Gate: full backend gate; the feature is wired but has no UI yet.

### Phase 3 — Frontend (PR 3)

- Types, API module, hook, components, i18n (all locales).
- Poll `GET /api/research/candidates/{job_id}` for search; show candidates with duplicate/failed badges; multi-select; submit import; reflect created sources via existing `['sources']` cache invalidation.
- Tests: colocated `*.test.tsx` for the picker logic and hook; `npm run lint`, `npm run test`, `npm run build`.
- Gate: frontend gate + full backend gate (contract unchanged).

### Phase 4 — Integration + docs (PR 4)

- Integration test (opt-in, marked/skipped by default like the existing skipped suites) that calls a **real** `mcp-orchestrator` (from `MCP_ORCHESTRATOR_URL`) and asserts a live `searxng_search` + one `web_scraper` round-trip returns parseable candidates.
- CHANGELOG entry, docs index registration, the PDR.
- This phase carries no new product code; it closes the loop on observability and documentation.

## Test strategy by phase

- **Unit (mocked HTTP):** Phases 1–2. The MCP client and both commands are tested against recorded/fake responses — deterministic, no network, no secrets. This is the bulk of coverage.
- **Integration (real MCP):** Phase 4, opt-in. Guarded by `MCP_ORCHESTRATOR_URL`/`MCP_ORCHESTRATOR_KEY` presence so CI skips it; run manually against a reachable deployment.
- **UI:** Phase 3, component + hook tests; end-to-end verification against a running stack is a manual QA pass, not a unit test.

## Risks and mitigations

| Risk | Mitigation |
|---|---|
| MCP returns Markdown, not structured data (verified) — parsing is fragile | Parsing lives only in `mcp_client.py`; prefer `structuredContent` if the orchestrator ever emits it, fall back to the parser; parser is unit-tested against recorded real payloads. |
| MCP API drift (the orchestrator is a separate deployment, not this repo) | Client is the single adapter; schema pinned in the spec; integration test in Phase 4 catches drift. |
| Session/auth churn (401, session loss, 400 on stale `Mcp-Session-Id`) | Client re-initializes on lost session; typed `ExternalServiceError` lets the command retry; never a stuck job. |
| Double-fetch (search scrapes, import re-scrapes) | `full_text` is persisted on `research_candidate` at search time; import reads it, does not re-scrape, and skips `process_source`. |
| SSRF / internal URLs from malicious search results | `validate_url()` before source creation; the MCP (not Open Notebook) is the actual fetcher; documented as non-hardening (§7 of the spec). |
| Prompt injection via scraped pages | Treat `full_text` as untrusted data; respect the MCP's `[EXTERNAL_UNTRUSTED_CONTENT]` fence; no new trust boundary. |
| Worker absence → jobs never run (silent) | Same operational caveat as today's source processing; documented in the spec that the worker must be running (`make worker-start`). |
| Result-volume blow-up (many hits × large pages) | `count` ≤ 20, `max_chars` cap, capped scrape concurrency. |

## Out of scope for the first delivery

- LLM synthesis / research-report generation (the Ask pipeline is untouched).
- PDF / image / rich-media extraction.
- Search history, saved queries, or candidate expiry/cleanup (candidates persist until a later cleanup story decides their TTL).
- `rss_reader`-based feeds, news categories, and any other MCP tool beyond the three listed.
- Any change to the Open Notebook MCP *server* (this is client-side only).
