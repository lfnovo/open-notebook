# Deep Research — Specification

> Status: proposal (not yet implemented). Maintained in this fork only; no upstream PRs.

## 1. Problem

Open Notebook has no way to pull material in from the internet: every `Source` is created by hand (an uploaded file, pasted text, or a single pasted URL). Its MCP integration is a *server* that exposes Open Notebook's own API to other assistants — it does not consume anything. A user researching a topic has to leave the app, search the web in a browser, and copy results back in one at a time.

## 2. Objective

Add a **web research** flow, in the spirit of Google Notebook LM's web import: given a question,

1. search the web,
2. fetch the text of the promising pages,
3. present **candidates** (title, domain, excerpt) for the user to choose from,
4. turn the chosen candidates into `Source` records with their text already extracted.

### Non-goals (out of scope for the first delivery)

- **No LLM synthesis.** "Deep research" here means web search + candidate import, *not* generating a research report or an answer. The existing Ask/chat features are unchanged.
- **No paid or commercial search APIs.** Search and extraction come from a self-hosted `mcp-orchestrator` (SearXNG + crawl4ai) reached through configuration. No third-party search, no per-query billing.
- **No streaming.** Search/import are background jobs polled by the client, not SSE.
- **No new AI providers, models or embeddings changes.** Imported sources reuse the existing embedding pipeline (`embed_source`) exactly as any other source.
- **No PDF/rich-media extraction** in v1 (see §7 edge cases).

## 3. User flow

1. In a notebook, the user opens a "Web research" entry point and types a query (optionally a language and a result cap).
2. The UI submits a search job and shows a progress state.
3. When the search completes, the UI lists **candidates** — one row per result with `title`, `domain`, and `excerpt` — and flags any that are already in the notebook (duplicate) or whose page failed to load.
4. The user selects the candidates to keep (multi-select) and confirms.
5. The UI submits an import job; each selected candidate becomes a `Source` linked to the notebook, with `asset.url` set and `full_text` already populated. Embedding runs as a separate `embed_source` job if requested.
6. The UI reports which sources were created (and which failed), then the sources appear in the notebook like any other.

## 4. Contracts

### 4.1 The MCP dependency (verified against the real server)

Open Notebook talks to **one** MCP server, `mcp-orchestrator` v0.1.0, over Streamable HTTP. Its base URL is **configuration, never code**: the client reads it from `MCP_ORCHESTRATOR_URL` (§4.2), so the same build works against any deployment. Hostnames, IPs and ports of the operator's network are deliberately absent from this document and from the code — see "No private infrastructure in the repo" in [AGENTS.md](../../AGENTS.md).

Tool names and input schemas below are read from the server's `/openapi.json` `x-mcp-info.available_tools` on a live deployment (2026-11-29), not from memory.

**Transport (verified):**

- Every request is `POST /mcp` with `Content-Type: application/json` and `Accept: application/json, text/event-stream`.
- First call `initialize` (protocolVersion `2025-06-18`); the response header `Mcp-Session-Id` must be captured and replayed on every later request.
- Then `notifications/initialized`, then `tools/call`.
- `tools/call` requires an `Authorization: Bearer <key>` header — a request without it returns HTTP 401 (verified). The key is read from `MCP_ORCHESTRATOR_KEY`, a server-side secret, never committed.
- The server exposes 19 tools; only three matter for v1.

**Tools used (real input schemas):**

`searxng_search` — self-hosted private SearXNG (Google/Bing/DDG/Wikipedia), no key, no tracking.

| param | type | required | notes |
|---|---|---|---|
| `query` | string | yes | the search query |
| `categories` | string | no | comma-separated: `general, news, images, science, it, map` (default `general`) |
| `count` | integer | no | max 20, default 10 |
| `language` | string | no | locale, e.g. `es-ES`, `en-US` |
| `time_range` | string | no | time filter |

`web_scraper` — plain HTTP fetch/extraction.

| param | type | required | notes |
|---|---|---|---|
| `url` | string | yes | must start `http://`/`https://` |
| `extract_type` | string | no | `text` (default), `html`, `links`, `images` |
| `selector` | string | no | optional CSS selector |

`browser_scraper` — crawl4ai, for JS-heavy / anti-bot pages; used as fallback when `web_scraper` fails.

| param | type | required | notes |
|---|---|---|---|
| `url` | string | yes | must start `http://`/`https://` |
| `extract_type` | string | no | `text` (default) or `raw html` |
| `max_chars` | integer | no | default 5000 |
| `selector` | string | no | CSS selector to wait for and extract |
| `wait_ms` | integer | no | JS render wait, default 3000 |

**Response shape (verified — important):** `tools/call` returns

```json
{"jsonrpc": "2.0", "id": N, "result": {"content": [{"type": "text", "text": "…"}]}}
```

There is **no `structuredContent`** and no JSON payload in v0.1.0 — every tool returns a single Markdown string in `content[0].text`. On failure the result carries `"isError": true` and the text is an error message. Concretely:

- `searxng_search` → Markdown list: `**Búsqueda:** <query>`, then per hit `**N. <title>** _<engine>_`, a `🔗 <url>` line, then the snippet. Title, URL and snippet must be **parsed out of this Markdown** by the client.
- `web_scraper` / `browser_scraper` → Markdown wrapped in a prompt-injection fence: `[EXTERNAL_UNTRUSTED_CONTENT]` … `**URL:** …` `**Title:** …` `**Content:** …` … `[/EXTERNAL_UNTRUSTED_CONTENT]`.

> Consequence for the design: `open_notebook/mcp_client.py` must own the Markdown parsing. If the orchestrator later adds `structuredContent`, the client should prefer it and fall back to the Markdown parser — the parser is the source of truth today.

### 4.2 MCP client (`open_notebook/mcp_client.py`)

One module that owns all MCP traffic, so future tools (rss_reader, etc.) reuse it:

- `McpClient(connect)` — holds `base_url`, `auth_key`; lazily performs `initialize` and keeps the `Mcp-Session-Id`; re-initializes on a lost session (400/404).
- `async def search(query, *, count=10, language=None) -> list[CandidateDraft]` — wraps `searxng_search` and parses Markdown into `(title, url, snippet)`.
- `async def fetch_text(url, *, max_chars=...) -> FetchedText` — `web_scraper` first, fall back to `browser_scraper`; parses the fence into `(title, text)`.
- Timeouts on every call; raises typed `ExternalServiceError` on transport/auth/HTTP failure and a domain error on parse failure, so the command's retry policy can decide.

### 4.3 API endpoints

Two new endpoints under a new router `api/routers/research.py`, registered in `api/main.py` with `prefix="/api"`. Both return a job id immediately (fire-and-forget, mirroring `POST /api/sources` async path).

`POST /api/research/search`

Request body:

```json
{
  "query": "string (required)",
  "notebook_id": "string (required)",
  "count": 10,
  "language": "en-US",
  "time_range": null
}
```

Response `201`:

```json
{
  "job_id": "string (command:<id>)",
  "status": "queued"
}
```

`POST /api/research/import`

Request body:

```json
{
  "notebook_id": "string (required)",
  "candidate_ids": ["research_candidate:<id>", "..."],
  "embed": true
}
```

Response `202`:

```json
{
  "job_id": "string (command:<id>)",
  "status": "queued"
}
```

`GET /api/research/candidates/{job_id}` — poll after search; returns the candidate list for the finished search job:

```json
{
  "query": "string",
  "status": "completed",
  "candidates": [
    {
      "id": "research_candidate:<id>",
      "url": "string",
      "title": "string|null",
      "domain": "string",
      "excerpt": "string",
      "already_imported": false,
      "fetch_status": "ok"
    }
  ]
}
```

`already_imported` is computed by reusing the existing `normalize_source_url` / `find_duplicate_sources` logic (issue #257) against the notebook; `fetch_status` is `ok | empty | failed` (see §7).

### 4.4 Data model (new table)

One new SCHEMAFULL table, added via a migration (`N.surrealql` + `N_down.surrealql`) and registered in `AsyncMigrationManager` (migrations are hand-listed, not discovered):

`research_candidate` — a durable record per web hit, so search and import are two separate jobs that don't re-scrape:

| field | type | notes |
|---|---|---|
| `session_id` | string (UUID) | groups candidates of one search |
| `url` | string | the hit URL |
| `title` | string \| none | from searxng or the scraped page |
| `domain` | string | hostname, for display and duplicate grouping |
| `excerpt` | string \| none | searxng snippet, else first ~200 chars of fetched text |
| `full_text` | string \| none | scraped text (capped by `max_chars`), null if fetch failed |
| `selected` | bool | set by the import command |
| `already_imported` | bool | stamped at search time from the duplicate lookup against existing sources (§4.3/§4.5); re-checked when importing |
| `source_id` | record \| none | link to the created `source`, null until imported |
| `created` / `updated` | datetime | standard |

A domain model `ResearchCandidate(ObjectModel)` and `api/models.py` request/response schemas follow the standard pattern.

### 4.5 Background commands (worker, `surreal-commands`)

Two commands registered in `commands/research_commands.py` and imported from `commands/__init__.py` (the worker loads `--import-modules commands`).

`research_search` — input `{query, notebook_id, count, language, time_range}`. Flow: `McpClient.search()` → for each hit, `McpClient.fetch_text()` (cap concurrency, e.g. 3 at a time) → upsert a `research_candidate` per hit (dedupe by normalized URL; mark duplicates of already-imported sources) → return `{candidate_ids, candidate_count, failed_count}`. Retry policy: `max_attempts` small (2–3), `stop_on=[ValueError, ConfigurationError]`; MCP-down/network failures raise so they retry.

`research_import` — input `{notebook_id, candidate_ids, embed}`. Flow: for each selected candidate, build a `Source(title=title, asset=Asset(url=url), full_text=full_text)`, `save()`, `add_to_notebook(notebook_id)`, and if `embed`, `source.vectorize()` (which submits `embed_source`). Skips a candidate whose `full_text` is empty (marks it `failed` rather than creating an empty source). Returns `{created: N, failed: N}`. This deliberately **does not** run `process_source` — the text is already extracted by the MCP, so no content-core re-fetch.

Command states are the same lifecycle the rest of the app uses, surfaced through `GET /api/commands/jobs/{job_id}` and (for sources) `GET /api/sources/{source_id}/status`: `queued → running → completed | failed` (plus `new`/`unknown`).

## 5. Error handling and edge cases

| Case | Behaviour |
|---|---|
| No search results | `research_search` completes with `candidates: []`; UI shows an explicit "no results" state, not an error. |
| A page fails to load (scraper error/timeout) | Candidate is kept with `excerpt` from the search snippet and `full_text=None`, `fetch_status="failed"`; the user can still see it but importing it is refused (or warned) since there is no text. |
| Non-textual result (PDF/image) | v1: treated as a failed/empty fetch (`fetch_status="failed"`, no text). PDF extraction is a non-goal; flagged as future work. |
| Duplicate domain across results | Search dedupes by normalized URL; results sharing a domain are still shown but not double-fetched. |
| Already-imported URL | Reuse `normalize_source_url` + duplicate lookup to set `already_imported=true` and skip re-import (import command refuses, or the UI pre-disables it). |
| MCP down / auth failure / session lost | `McpClient` raises typed errors; `research_search` retries per policy then fails the job with a clear message — never a job stuck `queued` forever. |
| Per-call timeout | Each scrape has a timeout; on timeout the candidate is marked `failed` and the rest proceed. |
| Import of a candidate deleted meanwhile | Treated as permanent (`NotFoundError` in `stop_on`), job fails without retrying the whole batch. |

## 6. Acceptance criteria (measurable)

1. Given a query that SearXNG answers, `POST /api/research/search` returns a job id, and polling it yields ≥1 candidate with non-empty `title`, `domain` and `excerpt` (or an explicit empty-result when SearXNG returns nothing).
2. Importing one candidate creates exactly one `source` with `asset.url` equal to the candidate URL, non-empty `full_text`, and a `reference` edge to the requested notebook.
3. Re-searching and importing the same URL a second time does not create a second source (duplicate detected).
4. With the MCP unreachable (bad URL/key), `research_search` fails the job with a descriptive error and does not leave a `queued` job behind.
5. A candidate whose page fails to load is reported with `fetch_status="failed"` and is not importable as an empty source.
6. Every new user-visible string is localised (i18n) and the source flows reuse the existing duplicate-check and embedding pipelines unchanged.

## 7. Security

- **Credentials.** The MCP bearer key is read from the environment (`MCP_ORCHESTRATOR_KEY`), never committed, never logged, never returned by any endpoint. No secret travels in the `research_*` payloads.
- **URLs.** Candidate URLs originate from the SearXNG results and are fetched by the MCP orchestrator (which is the SSRF surface), not by Open Notebook directly. Before creating a `source` the URL still passes `validate_url()` (the same guard as the existing link-source path) so a later `retry`/`process_source` cannot fetch an internal/metadata address. Note the existing `validate_url()` intentionally *allows* private/localhost addresses (self-hosted Ollama), so this is not a hard SSRF block — call this out in the code comment.
- **Prompt injection through web content.** The MCP already fences scraped content with `[EXTERNAL_UNTRUSTED_CONTENT]` (verified). Open Notebook must treat `full_text` as untrusted data: it is stored and chunked for embedding, never treated as an instruction, and the client strips (or, at minimum, never relies on) the fence markers as a trust signal. This is the same risk class as today's link-source import, so no new trust boundary is introduced — but the spec records it explicitly because the whole point of the feature is ingesting arbitrary third-party pages.
- **Bounds.** `count` is capped (≤20, matching the tool), per-page text is capped (`max_chars`), and concurrency in the scrape fan-out is capped, so a search cannot OOM the worker or hammer the MCP.

## 8. Observability

Log (via the existing `loguru` conventions) at `info`/`debug`:

- search job start/completion: query text (it is a research query, not PII), hit count, candidate count, failed-fetch count, elapsed time;
- per-candidate fetch outcome (url host + success/failure + error class) — never the full scraped text;
- MCP client lifecycle: session (re)establishment and any 401/parse-failure;
- import job: candidates selected, sources created, per-source errors.

Never log the MCP auth key, the full scraped content, or unrelated user data.

## 9. What is deliberately left "pending verification"

- The exact response schema of `GET /api/commands/jobs/{job_id}` (how a command's output object is surfaced for polling) was read from the architecture doc but not exercised end-to-end; the candidate-poll endpoint in §4.3 is specified against the documented pattern and must be confirmed during Phase 2.
- PDF / non-HTML handling inside `web_scraper`/`browser_scraper` was not probed; v1 treats it as a failed fetch.
- `searxng_search` behaviour with `categories`/`time_range`/`language` beyond the default was not exercised; schemas are cited from the manifest only.
