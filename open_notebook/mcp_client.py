"""Streamable-HTTP MCP client for the external orchestrator.

This module is the single owner of all MCP traffic toward the self-hosted
``mcp-orchestrator`` deployment reached through configuration (``MCP_ORCHESTRATOR_URL``
and ``MCP_ORCHESTRATOR_KEY`` in :mod:`open_notebook.config`). Future research
tools (search, scrape, and later additions) should obtain their data only through
this client so parsing and error contracts live in one place.

Wire contract (verified against orchestrator v0.1.0, see
``docs/7-DEVELOPMENT/deep-research-spec.md`` §4.1):

- Every request is ``POST {base}/mcp`` with ``Content-Type: application/json``
  and ``Accept: application/json, text/event-stream``.
- ``initialize`` is sent lazily on first use with ``protocolVersion`` "2025-06-18";
  the response's ``Mcp-Session-Id`` header is captured and replayed on every later
  request. A lost session (HTTP 400/404) triggers a single re-initialize + retry.
- ``notifications/initialized`` follows a successful initialize.
- ``tools/call`` carries ``Authorization: Bearer <key>``; a wrong key fails with
  HTTP 401 and is surfaced as a typed :class:`ExternalServiceError`.

Response contract: today every tool answer is a single Markdown document in
``content[0].text`` (no ``structuredContent``), so the parsers below are the
source of truth. If a future orchestrator emits ``structuredContent``, it is
preferred and the Markdown parser becomes the fallback. Scraped pages are
wrapped in an ``[EXTERNAL_UNTRUSTED_CONTENT] ... [/EXTERNAL_UNTRUSTED_CONTENT]``
fence: the markers are consumed here and never treated as a trust signal — the
payload itself stays untrusted data (spec §7).
"""

from __future__ import annotations

import asyncio
import json
import re
from dataclasses import dataclass
from typing import Any

import httpx
from loguru import logger

from open_notebook.exceptions import ExternalServiceError, OpenNotebookError


class McpToolError(ExternalServiceError):
    """A tool ran on the orchestrator and reported a failure itself.

    ``result.isError=true`` — e.g. the target page could not be fetched — is a
    domain failure reported by an otherwise healthy transport, while plain
    :class:`ExternalServiceError` covers transport/auth/HTTP-level problems.
    Carries the failing tool name for callers that branch on the failure kind
    (fetch_text uses it to decide the browser_scraper fallback).
    """

    def __init__(self, tool: str, message: str) -> None:
        super().__init__(f"MCP tool '{tool}' failed: {message}")
        self.tool = tool


class McpResponseParseError(OpenNotebookError):
    """The orchestrator's answer does not match the documented response format.

    Non-retryable by design: a drifted contract will not fix itself by sending
    the same request again. Callers' retry policies should stop on this.
    """


@dataclass(frozen=True, slots=True)
class CandidateDraft:
    """A raw web-search hit, before becoming a domain ResearchCandidate."""

    url: str
    title: str | None = None
    snippet: str | None = None


@dataclass(frozen=True, slots=True)
class FetchedText:
    """Text scraped from one page, as parsed out of the untrusted-content fence."""

    title: str | None
    text: str


MCP_PROTOCOL_VERSION = "2025-06-18"

#: searxng_search default answer size (matches the tool schema).
DEFAULT_SEARCH_COUNT = 10
#: Hard cap on count, matching the tool schema maximum (spec §7 bounds).
MAX_SEARCH_COUNT = 20
#: Client-side cap on the text kept per scraped page. browser_scraper receives
#: it server-side; web_scraper has no such argument, so the answer is cut here.
DEFAULT_FETCH_MAX_CHARS = 20_000

_DEFAULT_TIMEOUT_SECONDS = 60.0
_MCP_HTTP_PATH = "/mcp"
_SESSION_HEADER = "mcp-session-id"
_LOST_SESSION_STATUSES = frozenset({400, 404})

_FENCE_OPEN = "[EXTERNAL_UNTRUSTED_CONTENT]"
_FENCE_CLOSE = "[/EXTERNAL_UNTRUSTED_CONTENT]"

# searxng_search emits "**Búsqueda:** <query>" (localized header), then per hit
# "**N. <title>** _<engines>_", a "🔗 <url>" line and the snippet text.
_SEARCH_HEADER_RE = re.compile(r"\*\*\s*(?:Búsqueda|Search)\s*:?\s*\*\*")
_SEARCH_RESULT_RE = re.compile(r"^\*\*\d+\.\s+(.+?)\*\*.*$", re.MULTILINE)
_SEARCH_URL_RE = re.compile(r"^🔗\s*(\S+)", re.MULTILINE)

# searxng_search answers an empty search with a bare localized line and no
# header or hit markers ("No se encontraron resultados para: <query>", the
# tool's only verified wording). The English wording is accepted too: the
# orchestrator does not emit it today, but a future localization must not
# break the client.
_SEARCH_NO_RESULTS_RE = re.compile(
    r"No se encontraron resultados para:.*|No results found.*", re.IGNORECASE
)

# web_scraper / browser_scraper emit a fenced envelope with **URL:** / **Title:**
# / **Content:** lines; the content body follows the **Content:** line.
_SCRAPE_TITLE_RE = re.compile(r"^\*\*Title:\*\*\s*(.*)$", re.MULTILINE)
_SCRAPE_CONTENT_RE = re.compile(r"^\*\*Content:\*\*\s*", re.MULTILINE)

_CLIENT_NAME = "open-notebook"
_CLIENT_VERSION = "1.0.0"


@dataclass(frozen=True, slots=True)
class _ToolOutcome:
    """Decoded tools/call result: raw text, optional structuredContent, error flag."""

    text: str
    structured: Any
    is_error: bool


class McpClient:
    """HTTP transport to the MCP orchestrator plus tool result parsing.

    Usage: build one instance with the configured ``base_url`` (with or without
    the ``/mcp`` path) and ``auth_key``, then call :meth:`search` /
    :meth:`fetch_text` repeatedly; the session is (re)established lazily and
    ``aclose`` frees the underlying HTTP client when done. ``transport`` is an
    injection seam for tests (``httpx.MockTransport``); production leaves it as
    ``None``.
    """

    def __init__(
        self,
        base_url: str,
        auth_key: str,
        *,
        timeout: float = _DEFAULT_TIMEOUT_SECONDS,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self.base_url = base_url.strip().rstrip("/")
        self.auth_key = auth_key.strip()
        self._timeout = timeout
        self._transport = transport
        self._session_id: str | None = None
        self._client: httpx.AsyncClient | None = None
        self._session_lock = asyncio.Lock()
        self._request_id = 0

    async def search(
        self,
        query: str,
        *,
        count: int = DEFAULT_SEARCH_COUNT,
        language: str | None = None,
        time_range: str | None = None,
    ) -> list[CandidateDraft]:
        """Run ``searxng_search`` and return parsed ``(title, url, snippet)`` drafts.

        ``count`` is clamped to the tool's 1..20 range. ``language`` and
        ``time_range`` are forwarded only when set. A clean "no results" answer
        returns ``[]``; a malformed answer raises :class:`McpResponseParseError`.
        """
        arguments: dict[str, Any] = {
            "query": query,
            "count": min(max(count, 1), MAX_SEARCH_COUNT),
        }
        if language is not None:
            arguments["language"] = language
        if time_range is not None:
            arguments["time_range"] = time_range
        outcome = await self._call_tool("searxng_search", arguments)
        structured = _drafts_from_structured(outcome.structured)
        if structured is not None:
            return structured
        return _parse_search_markdown(outcome.text)

    async def fetch_text(
        self, url: str, *, max_chars: int = DEFAULT_FETCH_MAX_CHARS
    ) -> FetchedText:
        """Scrape ``url`` with ``web_scraper``, falling back to ``browser_scraper``.

        ``max_chars`` caps the returned text (spec §7 bounds); it is passed to
        browser_scraper and applied client-side to the web_scraper answer, which
        has no server-side cap. The browser fallback runs only when the plain
        scraper's *tool* fails (transport/auth problems and parse errors are
        raised, not swallowed — a broken orchestrator is not worth a second call).

        Raises:
            McpToolError: both scrapers report a tool-level failure.
            McpResponseParseError: an answer cannot be parsed (contract drift).
            ExternalServiceError: transport, auth or HTTP failure, lost session
                that survives a re-initialize, or timeouts.
        """
        try:
            outcome = await self._call_tool(
                "web_scraper", {"url": url, "extract_type": "text"}
            )
        except McpToolError as exc:
            logger.info(
                "web_scraper failed for {}; falling back to browser_scraper ({})",
                url,
                exc,
            )
        else:
            return _fetched_from_outcome(outcome, max_chars)

        outcome = await self._call_tool(
            "browser_scraper",
            {"url": url, "extract_type": "text", "max_chars": max_chars},
        )
        return _fetched_from_outcome(outcome, max_chars)

    async def aclose(self) -> None:
        """Release the HTTP client and forget the session id."""
        if self._client is not None:
            await self._client.aclose()
            self._client = None
        self._session_id = None

    # ------------------------------------------------------------------ #
    # Transport internals
    # ------------------------------------------------------------------ #

    def _get_client(self) -> httpx.AsyncClient:
        if self._client is None:
            if not self.base_url:
                raise ExternalServiceError(
                    "MCP orchestrator base URL is not configured; set MCP_ORCHESTRATOR_URL"
                )
            self._client = httpx.AsyncClient(
                transport=self._transport,
                timeout=httpx.Timeout(self._timeout),
            )
        return self._client

    def _endpoint_url(self) -> str:
        if self.base_url.endswith(_MCP_HTTP_PATH):
            return self.base_url
        return self.base_url + _MCP_HTTP_PATH

    def _next_request_id(self) -> int:
        self._request_id += 1
        return self._request_id

    async def _ensure_session(self) -> None:
        async with self._session_lock:
            if self._session_id is None:
                await self._initialize()

    async def _initialize(self) -> None:
        request_id = self._next_request_id()
        payload: dict[str, Any] = {
            "jsonrpc": "2.0",
            "id": request_id,
            "method": "initialize",
            "params": {
                "protocolVersion": MCP_PROTOCOL_VERSION,
                "capabilities": {},
                "clientInfo": {"name": _CLIENT_NAME, "version": _CLIENT_VERSION},
            },
        }
        response = await self._exchange(payload, session_id=None)
        self._raise_for_status(response, "initialize")
        body = _jsonrpc_response(response, request_id)
        if "error" in body:
            raise ExternalServiceError(f"MCP initialize failed: {_error_message(body)}")
        session_id = response.headers.get(_SESSION_HEADER, "")
        if not session_id:
            raise ExternalServiceError(
                "MCP initialize did not issue an Mcp-Session-Id; "
                "the endpoint is not a Streamable-HTTP MCP server"
            )
        self._session_id = session_id
        await self._notify_initialized(session_id)
        logger.info("Session established with the MCP orchestrator")

    async def _notify_initialized(self, session_id: str) -> None:
        notification: dict[str, Any] = {
            "jsonrpc": "2.0",
            "method": "notifications/initialized",
        }
        response = await self._exchange(notification, session_id=session_id)
        if not (200 <= response.status_code < 300):
            self._raise_for_status(response, "notifications/initialized")

    async def _call_tool(self, name: str, arguments: dict[str, Any]) -> _ToolOutcome:
        await self._ensure_session()
        result = await self._rpc(
            "tools/call",
            {"name": name, "arguments": arguments},
            use_session=True,
        )
        outcome = _outcome_from_result(name, result)
        if outcome.is_error:
            raise McpToolError(
                name, outcome.text or "the tool reported an error without details"
            )
        return outcome

    async def _rpc(
        self, method: str, params: dict[str, Any], *, use_session: bool
    ) -> dict[str, Any]:
        """Send a JSON-RPC request and return its ``result`` object.

        A 400/404 on a request that carried a session id means the server lost
        (or never recognized) the session: re-initialize once and retry the same
        request with a fresh id before giving up.
        """
        request_id = self._next_request_id()
        payload: dict[str, Any] = {
            "jsonrpc": "2.0",
            "id": request_id,
            "method": method,
            "params": params,
        }
        sent_session = self._session_id if use_session else None
        response = await self._exchange(payload, session_id=sent_session)

        if sent_session and response.status_code in _LOST_SESSION_STATUSES:
            logger.warning(
                "MCP orchestrator returned {} for a sessioned request; re-initializing",
                response.status_code,
            )
            self._session_id = None
            await self._ensure_session()
            request_id = self._next_request_id()
            payload = {**payload, "id": request_id}
            response = await self._exchange(payload, session_id=self._session_id)

        self._raise_for_status(response, method)
        body = _jsonrpc_response(response, request_id)
        if "error" in body:
            raise ExternalServiceError(f"MCP {method} failed: {_error_message(body)}")
        result = body.get("result")
        if not isinstance(result, dict):
            raise McpResponseParseError(f"MCP {method} returned a non-object result")
        return result

    async def _exchange(
        self, payload: dict[str, Any], *, session_id: str | None
    ) -> httpx.Response:
        headers = {
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
        }
        if self.auth_key:
            headers["Authorization"] = f"Bearer {self.auth_key}"
        if session_id:
            headers[_SESSION_HEADER] = session_id
        client = self._get_client()
        try:
            return await client.post(
                self._endpoint_url(), json=payload, headers=headers
            )
        except httpx.TimeoutException as exc:
            raise ExternalServiceError(
                f"MCP orchestrator request timed out after {self._timeout:g}s "
                f"({self._endpoint_url()})"
            ) from exc
        except httpx.RequestError as exc:
            raise ExternalServiceError(
                f"MCP orchestrator is unreachable at {self._endpoint_url()} "
                f"({exc.__class__.__name__})"
            ) from exc

    def _raise_for_status(self, response: httpx.Response, call: str) -> None:
        status = response.status_code
        if status == 401:
            raise ExternalServiceError(
                "MCP orchestrator rejected credentials (HTTP 401); "
                "check MCP_ORCHESTRATOR_KEY"
            )
        if not (200 <= status < 300):
            raise ExternalServiceError(
                f"MCP orchestrator {call} returned HTTP {status}: {_brief(response.text)}"
            )


# ---------------------------------------------------------------------- #
# Wire decoding helpers
# ---------------------------------------------------------------------- #


def _jsonrpc_response(response: httpx.Response, request_id: int) -> dict[str, Any]:
    """Extract the JSON-RPC response object, tolerating SSE-framed answers."""
    text = response.text
    payload: Any = _maybe_json(text)
    if payload is None:
        payload = _payload_from_sse(text, request_id)
    if isinstance(payload, dict) and ("result" in payload or "error" in payload):
        return payload
    raise McpResponseParseError(
        f"MCP response is neither JSON-RPC nor an SSE stream: {_brief(text)}"
    )


def _maybe_json(text: str) -> Any:
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        return None


def _payload_from_sse(text: str, request_id: int) -> dict[str, Any] | None:
    """Pick the JSON-RPC response frame out of a ``text/event-stream`` body."""
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line.startswith("data:"):
            continue
        try:
            frame = json.loads(line.removeprefix("data:").strip())
        except json.JSONDecodeError:
            continue
        if not isinstance(frame, dict) or frame.get("id") != request_id:
            continue
        if "result" in frame or "error" in frame:
            return frame
    return None


def _outcome_from_result(tool: str, result: Any) -> _ToolOutcome:
    if not isinstance(result, dict):
        raise McpResponseParseError(
            f"tools/call for {tool} returned a non-object result"
        )
    is_error = result.get("isError") is True
    text = ""
    content = result.get("content")
    if not isinstance(content, list):
        content = []
    for block in content:
        if isinstance(block, dict) and block.get("type") == "text":
            value = block.get("text")
            if isinstance(value, str):
                text = value
                break
    return _ToolOutcome(
        text=text, structured=result.get("structuredContent"), is_error=is_error
    )


def _error_message(body: dict[str, Any]) -> str:
    error = body.get("error")
    if isinstance(error, dict) and isinstance(error.get("message"), str):
        return error["message"]
    return str(error)


def _brief(text: str, limit: int = 160) -> str:
    """One-line preview of a body, for error messages only."""
    collapsed = " ".join(text.split())
    if len(collapsed) <= limit:
        return collapsed
    return collapsed[: limit - 1] + "…"


# ---------------------------------------------------------------------- #
# structuredContent decoders (preferred when the orchestrator emits them)
# ---------------------------------------------------------------------- #


def _first_present_str(data: dict[str, Any], keys: tuple[str, ...]) -> str | None:
    """Value of the first key present, only when it is a string."""
    for key in keys:
        if key in data and isinstance(data[key], str):
            return data[key]
    return None


def _drafts_from_structured(structured: Any) -> list[CandidateDraft] | None:
    """Decode structuredContent into candidates; ``None`` means "not usable"."""
    items: Any
    if isinstance(structured, dict):
        items = None
        for key in ("results", "candidates", "content"):
            value = structured.get(key)
            if isinstance(value, list):
                items = value
                break
        if items is None:
            return None
    elif isinstance(structured, list):
        items = structured
    else:
        return None
    drafts: list[CandidateDraft] = []
    for item in items:
        if not isinstance(item, dict):
            return None  # unexpected item shape: fall back to the Markdown parser
        url = _first_present_str(item, ("url", "link", "href"))
        if url is None:
            return None
        drafts.append(
            CandidateDraft(
                url=url,
                title=_first_present_str(item, ("title", "name")),
                snippet=_first_present_str(item, ("snippet", "description", "excerpt")),
            )
        )
    return drafts


def _fetched_from_structured(structured: Any) -> FetchedText | None:
    if not isinstance(structured, dict):
        return None
    text = _first_present_str(
        structured, ("text", "content", "content_text", "markdown")
    )
    if text is None:
        return None
    return FetchedText(title=_first_present_str(structured, ("title",)), text=text)


# ---------------------------------------------------------------------- #
# Markdown parsers (the source of truth for orchestrator v0.1.0)
# ---------------------------------------------------------------------- #


def _parse_search_markdown(text: str) -> list[CandidateDraft]:
    """Parse the ``searxng_search`` Markdown list into candidates.

    Each hit is a ``**N. Title** _engines_`` header, a ``🔗 <url>`` line and a
    snippet. A block whose URL line is missing is skipped; a clean empty result
    is either the verified bare "no results" line (neither header nor blocks)
    or a search header without blocks; anything else is a contract-drift parse
    failure.
    """
    markers = list(_SEARCH_RESULT_RE.finditer(text))
    if not markers:
        if _SEARCH_NO_RESULTS_RE.fullmatch(" ".join(text.split())):
            return []  # the live empty answer: a bare "no results" line
        if _SEARCH_HEADER_RE.search(text):
            return []  # header without hits: the search simply found nothing
    drafts: list[CandidateDraft] = []
    for index, marker in enumerate(markers):
        end = markers[index + 1].start() if index + 1 < len(markers) else len(text)
        block = text[marker.end() : end]
        url_match = _SEARCH_URL_RE.search(block)
        if url_match is None:
            logger.debug(
                "searxng_search hit {} has no URL line; skipping it", index + 1
            )
            continue
        draft = CandidateDraft(
            url=url_match.group(1),
            title=marker.group(1).strip() or None,
            snippet=_snippet_from_block(block) or None,
        )
        drafts.append(draft)
    if not drafts:
        raise McpResponseParseError(
            "searxng_search output does not match the documented Markdown format: "
            f"{_brief(text)}"
        )
    return drafts


def _snippet_from_block(block: str) -> str:
    """Lines of a hit block minus the URL line, keeping the line structure."""
    lines = [
        line
        for line in block.splitlines()
        if line.strip() and not line.lstrip().startswith("🔗")
    ]
    return "\n".join(lines).strip()


def _fetched_from_outcome(outcome: _ToolOutcome, max_chars: int) -> FetchedText:
    parsed = _fetched_from_structured(outcome.structured)
    if parsed is None:
        parsed = _parse_scrape_markdown(outcome.text)
    return FetchedText(title=parsed.title, text=_clamp_text(parsed.text, max_chars))


def _parse_scrape_markdown(text: str) -> FetchedText:
    """Parse the scraped-page envelope into ``(title, text)``.

    The fence marks where the orchestrator's own wrapper ends and untrusted
    page data begins — it is consumed, never treated as a trust signal. The cut
    is made at the *first* closing marker: a malicious page that echoes the
    markers can at worst truncate the stored text, and nothing after the
    wrapper is data.
    """
    _, open_found, remainder = text.partition(_FENCE_OPEN)
    if not open_found:
        raise McpResponseParseError(
            f"scrape response is missing the {_FENCE_OPEN} fence: {_brief(text)}"
        )
    inner, close_found, _tail = remainder.partition(_FENCE_CLOSE)
    if not close_found:
        raise McpResponseParseError(
            f"scrape response is missing the {_FENCE_CLOSE} closing fence"
        )
    title: str | None = None
    title_match = _SCRAPE_TITLE_RE.search(inner)
    if title_match and title_match.group(1).strip():
        title = title_match.group(1).strip()
    content_match = _SCRAPE_CONTENT_RE.search(inner)
    if content_match is None:
        raise McpResponseParseError(
            "scrape response is missing the **Content:** section"
        )
    content = inner[content_match.end() :].strip()
    return FetchedText(title=title, text=content)


def _clamp_text(text: str, max_chars: int) -> str:
    if max_chars < 0:  # a negative cap is meaningless; treat it as unlimited
        return text
    return text[:max_chars]
