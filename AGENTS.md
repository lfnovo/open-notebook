# Open Notebook

Research assistant that people host themselves: sources, notes, search, chat and podcasts, with the AI provider they choose. **It has to keep working for someone at home**: any provider, one small machine, data that already exists.

- What your change reaches: @ARCHITECTURE.md
- How to start and how to open a PR: @CONTRIBUTING.md
- Why it is this way: @decisions/INDEX.md. Open the files that touch your change; `features.json` maps features to them. An active decision wins over any other document. If your change contradicts one, stop and ask.
- What blocks a merge: `REVIEW.md`.
- What the product is and is not: `VISION.md`.

## Commands

```bash
uv run ruff check . && uv run ruff format --check . && uv run python -m mypy .
uv run pytest tests/                                  # needs no database or provider
(cd frontend && npm run lint && npm run test && npm run build)
python3 scripts/check_md_links.py                     # after editing docs
make start-all                                        # database, API, worker, interface
```

CI runs all of the checks: run all of them, not only the tests of your change. A developer `.env` makes the tests use the real database.

The Next.js here is newer than your training data: read `frontend/node_modules/next/dist/docs/` before using its APIs.

## A change is done when
<!-- shared: kept current by the oss-maintainer `setup` skill; delete both markers to make this text yours -->

- Every place with the same pattern is fixed. Search the code; a list in the issue may be incomplete.
- Its tests fail without it, and cover `None`, empty, `0`, `False`, malformed data and the limits.
- No input or data is dropped silently.
- Claims about an external API, yours or a reviewer's, link to its official docs.
- `docs/` and `CHANGELOG.md` match what the user will notice.
- You read the whole diff again after the last fix.

An old bug found on the way: fix it here if it is small and of the same kind, otherwise open an issue.
<!-- /shared -->

## Here it is also done when

- Its twin has it too: [What your change reaches](ARCHITECTURE.md#what-your-change-reaches) lists the pairs.
- It follows the [playbook](docs/7-DEVELOPMENT/change-playbooks.md) for its kind (field, endpoint, provider, graph, job, migration, language): each names the lists kept by hand, which nothing checks.
- **API:** errors are the types in `open_notebook/exceptions.py`; values reach a query as parameters; an address from the user goes through `validate_url()`; no answer carries a key.
- **Interface:** every text goes through `t()` and into every locale, a count as plural forms and never as a number next to a word. Colors are tokens, sides are `start` and `end`. You looked at it on a narrow screen and in both themes.
- **Late answers:** a response that arrives after the user moved on changes nothing, and a second click does not start a second job.

Release, triage and discussions follow `.maintainer/`.
