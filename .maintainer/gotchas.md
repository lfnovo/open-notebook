# Gotchas

Fragile areas and lessons learned. Retros append here; a gotcha that holds up three times
graduates to the process document or to a test.

Release-specific gotchas (version bump hygiene, re-cut after a post-tag fix, RC stack ports,
local tags shadowing pushed images, opt-in runtime gating) have their home in
[`.github/RELEASE_PROCESS.md` → Known Gotchas](../.github/RELEASE_PROCESS.md#known-gotchas);
do not duplicate them here.

- **The backend suite runs against the live dev database** when a developer `.env` is loaded.
  Snapshot per-table counts (at least `credential`) before and after; a diff means a test
  leaks writes (48 leaked credentials caught in v1.12.0).
- **An unknown field in a request is dropped in silence.** Pydantic ignores it, so a call that
  looks limited may not be. Check the request model before assuming that a field works.
- **Provider aliases are mapped in more than one place.** `anthropic_compatible` is mapped to
  Esperanto's `anthropic` in `open_notebook/ai/models.py`; any resolver that bypasses
  `ModelManager.get_model()` (podcasts did, #1347) must use the shared helper or it breaks.
- **Async jobs need the worker.** Podcasts, embeddings and source processing queue forever
  without `make worker-start`; a "hangs" report with no worker log is usually this.
- **Containerized app + host services**: credentials pointing at Ollama or LM Studio on the
  host need `http://host.docker.internal:<port>`, not `localhost`.
- **Dev-machine ports may belong to other projects**: check who owns 3000/5055/8000 before
  starting or killing anything; the frontend runs fine on `PORT=3001 npm run dev`.
- **The next decision number is taken at merge.** Several open PRs often claim the same one
  (four did in September 2026). At merge, give the file, its `id` and every reference to
  it (`features.json`, the title inside the file, links) the next free number, then run
  `python3 scripts/decisions.py index` and `check`; CI fails on a repeated number.
