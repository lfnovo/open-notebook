"""Opt-in integration test: the MCP client against a live mcp-orchestrator.

Deep-research Phase 4. This is the only test in the suite that touches the
network for the orchestrator: it skips unless BOTH `MCP_ORCHESTRATOR_URL`
and `MCP_ORCHESTRATOR_KEY` are set in the environment, so CI and any local
run without credentials never call a deployment. Run it manually with the
environment present (no host or path is hardcoded here; the deployment is
reached only through the same variables the backend reads):

    export MCP_ORCHESTRATOR_URL=...
    export MCP_ORCHESTRATOR_KEY=...
    uv run pytest tests/integration -v

It asserts the two wire round-trips the feature depends on:
`searxng_search` returns parseable candidates (title/url/snippet) and
`web_scraper` returns parseable text for one of them (the untrusted-content
fence is consumed on the wire, not just in unit fixtures).
"""

import os

import pytest

from open_notebook.mcp_client import FetchedText, McpClient


def _orchestrator_env() -> tuple[str, str] | None:
    """Return (base_url, auth_key) when both variables are configured."""
    url = os.environ.get("MCP_ORCHESTRATOR_URL", "").strip()
    key = os.environ.get("MCP_ORCHESTRATOR_KEY", "").strip()
    if url and key:
        return url, key
    return None


_HAS_ORCHESTRATOR_ENV = _orchestrator_env() is not None

pytestmark = [
    pytest.mark.asyncio,
    pytest.mark.skipif(
        not _HAS_ORCHESTRATOR_ENV,
        reason=(
            "opt-in: set MCP_ORCHESTRATOR_URL and MCP_ORCHESTRATOR_KEY to "
            "run against a live mcp-orchestrator deployment"
        ),
    ),
]


async def test_searxng_search_and_web_scraper_round_trip() -> None:
    env = _orchestrator_env()
    assert env is not None
    url, key = env

    client = McpClient(base_url=url, auth_key=key)
    try:
        drafts = await client.search("open notebook", count=3)
        assert drafts, "live searxng_search returned no parseable candidates"

        first = drafts[0]
        assert first.url and first.title, "candidate must carry title and url"
        assert first.url.startswith(("http://", "https://"))
        # Snippet is optional by the wire contract, but never empty when set.
        assert first.snippet is None or first.snippet != ""

        fetched = await client.fetch_text(first.url, max_chars=2_000)
        assert isinstance(fetched, FetchedText)
        assert fetched.text and fetched.text.strip(), (
            "web_scraper round-trip returned text that did not parse out of "
            "the untrusted-content fence"
        )
        assert fetched.title is None or isinstance(fetched.title, str)
    finally:
        await client.aclose()
