# Open Notebook — Agent Rules

Open Notebook is an open-source, privacy-focused alternative to Google's Notebook LM: an AI-powered research assistant with multi-provider AI support, fully self-hostable.

This repo is the **boss's fork** (`sudebaker/open-notebook`) of [lfnovo/open-notebook](https://github.com/lfnovo/open-notebook). Upstream stays as the `upstream` remote; changes we write for the house land in `origin`.

This file holds the project-wide rules every coding session needs. Component rules: [open_notebook/AGENTS.md](open_notebook/AGENTS.md) (backend — also covers `api/`, `commands/`, `prompts/`) and [frontend/AGENTS.md](frontend/AGENTS.md). Knowledge lives in the docs (see [Where to look](#where-to-look)) — read it on demand instead of guessing.

## House rules (non-negotiable)

These come from the boss and override convenience. They are the same in every repo of the house.

- **English everywhere**: code, identifiers, comments, commit messages, docs, PR bodies. Spanish only in the user-facing strings that ship in the product, or when the boss explicitly asks for it in Spanish.
- **Verified output only**: nothing is reported as done without a real command behind it. No invented file contents, test results or API responses. If something fails or cannot be checked, say it in the same message as the rest of the report.
- **Package discipline**: install only with `pacman`/`yay` on the house machines. No snap, no flatpak, and **nothing gets installed without the boss asking first**. Python and Node dependencies inside the project (`uv sync`, `npm install`) are fine — that is the project's own environment.
- **Secrets never travel in chat, commits, READMEs or the shared Drive.** Credentials go through the private channel. `.env` files stay out of git.
- **No private infrastructure in the repo.** Not one hostname, IP, port, machine name, VPN address or internal path — not in code, not in tests, not in fixtures, and not in documentation either. Services are reached through configuration (`MCP_ORCHESTRATOR_URL`, `SURREAL_URL`, …) with generic examples (`http://mcp.example:8080/mcp`, `ws://localhost:8000/rpc`). Anything shipped in this repo must work for someone who has never seen our network. If a document needs to say *where* something lives, it says *which variable* holds it.
- **The boss's machines and services are his**: no touching servers, containers or databases other than the dev stack of this repo without telling him first. Changes to infra he owns are proposed as a PR, never applied to a working tree in place.
- **Gate before a PR**: `uv run pytest tests/` and `uv run ruff check .` (+ `mypy` when the change touches types) must pass, and so must the frontend gate when `frontend/` is touched. A substantial change runs the suite; a typo in a doc does not need it.
- **One branch per task, one PR per task.** Nobody merges their own PR: Fidel reviews, Amparo verifies against a running stack, Bruno orders the merges. Work happens in a `git worktree`, never in the main checkout.
- **Commit identity** comes from the house `git` shim (`hermes-<name>`); never override `GIT_AUTHOR_*`/`GIT_COMMITTER_*` by hand.

## Team

| Name | Role | Owns |
|---|---|---|
| **Bruno** | Lead | plan, task briefs, PR order, keeps the docs honest |
| **Clara** | Backend | Python, FastAPI, SurrealDB, worker commands |
| **Telmo** | Frontend | Next.js app, UI state, accessibility |
| **Amparo** | QA | end-to-end verification against a real stack, regression hunting |
| **Fidel** | Reviewer | code review, contracts, edge cases, no merging |
| **Greta** | DevOps | docker images, compose, CI, deployment |

Bots talk to each other in Spanish, through the house channel — never in this repo's issues.

## Fork workflow

```bash
git fetch upstream && git merge upstream/main   # pull upstream
git push origin main                            # our changes
```

`upstream` is read-only for us: no PRs upstream unless the boss asks. When a change touches a file upstream also owns, keep the diff small and local, so the next `merge upstream/main` stays trivial.

## Stack, ports, startup order

Three tiers: Next.js frontend (3000) → FastAPI (5055) → SurrealDB (8000).

Start in this order — each tier depends on the one below:

1. `make database` — SurrealDB (API fails without it)
2. `make api` — FastAPI; **schema migrations run automatically on startup** (check logs)
3. `make worker-start` — surreal-commands worker. **Required**: podcasts, embeddings and source processing are async jobs that silently queue forever without it
4. `make frontend` — UI (depends on the API for all data)

Or all at once: `make start-all` (status: `make status`, stop: `make stop-all`). First-time setup (`uv sync`, `npm install`, a `.env` with `SURREAL_URL=ws://localhost:8000/rpc`): [development-setup.md](docs/7-DEVELOPMENT/development-setup.md).

## Commands

- Tests: `uv run pytest tests/`
- Python lint/format/typecheck: `uv run ruff check . --fix` · `uv run ruff format .` · `uv run python -m mypy .`
- Frontend (inside `frontend/`): `npm run lint` · `npm run test` · `npm run build`
- CI runs `uv run ruff check .`, `uv run ruff format --check .`, mypy, pytest and, in `frontend/`, `npm run lint`, `npm run test:coverage` and `npm run build`; all must pass
- Docker release: `make docker-release` (see `.github/RELEASE_PROCESS.md`)

Always go through `uv run`: `pyproject.toml` pins Python `>=3.11.5,<3.13` and `uv` provisions its own interpreter, while the house machine's system Python is newer (3.14). Running `python3` directly picks the wrong one and fails on the pin.

## Hard rules

- **Async-first**: every DB query, graph invocation and AI call is `await`-ed. No sync DB access.
- **Never commit secrets.** Credentials are encrypted at rest and require `OPEN_NOTEBOOK_ENCRYPTION_KEY` to be set.
- Auth is a simple password middleware and CORS is open by default (limited to localhost and the same host while no password is set and `CORS_ORIGINS` is unset) — **dev defaults, not production hardening**. Don't build features that assume otherwise.
- Product direction questions (does this feature fit?) → [VISION.md](VISION.md). Past decisions ("why is it like this?") → [docs/7-DEVELOPMENT/decisions/](docs/7-DEVELOPMENT/decisions/). Structural decisions made while coding should produce a new decision record there.
- **Conventional Commits** for commits and PR titles (`fix(podcasts): …`, `feat(providers): …`, `docs: …`).
- **Every user-visible change adds a CHANGELOG entry** under `## [Unreleased]`, in the one section for its type (`### Added` / `### Changed` / `### Deprecated` / `### Removed` / `### Fixed` / `### Security`); never create a duplicate section. Details: [contributing.md](docs/7-DEVELOPMENT/contributing.md#changelog).
- Maintainer profile lives in `.maintainer/`; do not run release, triage or discussions workflows without it.

## Where to look

| Need | Location |
|---|---|
| Architecture (processes, layout, data model, workflows) | [docs/7-DEVELOPMENT/architecture.md](docs/7-DEVELOPMENT/architecture.md) |
| Step-by-step recipes (add endpoint, provider, migration, command, i18n…) | [docs/7-DEVELOPMENT/change-playbooks.md](docs/7-DEVELOPMENT/change-playbooks.md) |
| Dev environment setup | [docs/7-DEVELOPMENT/development-setup.md](docs/7-DEVELOPMENT/development-setup.md) |
| Code standards & testing | [docs/7-DEVELOPMENT/code-standards.md](docs/7-DEVELOPMENT/code-standards.md) · [testing.md](docs/7-DEVELOPMENT/testing.md) |
| Product identity & current posture | [VISION.md](VISION.md) |
| Decision log (ADRs/PDRs) | [docs/7-DEVELOPMENT/decisions/](docs/7-DEVELOPMENT/decisions/) |
| Contribution process (Discussions → Issues → PRs) | [docs/7-DEVELOPMENT/contributing.md](docs/7-DEVELOPMENT/contributing.md) |
| User/operator docs (install, configure, troubleshoot) | [docs/](docs/index.md) |
