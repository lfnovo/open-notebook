"""Unit tests for the deep research commands (offline).

Both command functions run against a fake ``McpClient`` and fake domain layer
(monkeypatched at the ``commands.research_commands`` seams), so the suite never
touches SurrealDB or the network. The fake client mirrors the real client's
public surface (search / fetch_text / aclose), including the typed errors it
can raise.
"""

import asyncio
import uuid
from types import SimpleNamespace
from typing import Any, Dict, List, Optional

import pytest

from commands import research_commands
from commands.research_commands import (
    ResearchImportInput,
    ResearchSearchInput,
    research_import_command,
    research_search_command,
)
from open_notebook.exceptions import ExternalServiceError, NotFoundError
from open_notebook.mcp_client import CandidateDraft, FetchedText, McpToolError


def hit(url: str, title: str = "A Title", snippet: str = "A snippet") -> CandidateDraft:
    return CandidateDraft(url=url, title=title, snippet=snippet)


def fetched(text: str, title: str = "Fetched Title") -> FetchedText:
    return FetchedText(title=title, text=text)


class FakeMcpClient:
    """Stands in for the orchestrator client; records every call."""

    def __init__(self) -> None:
        self.search_results: List[CandidateDraft] = []
        self.search_error: Optional[Exception] = None
        self.search_kwargs: Dict[str, Any] = {}
        self.fetch_errors: Dict[str, Exception] = {}
        self.fetch_texts: Dict[str, str] = {}
        self.fetch_calls: List[str] = []
        self.closed = False

    async def search(
        self,
        query: str,
        *,
        count: int = 10,
        language: Optional[str] = None,
        time_range: Optional[str] = None,
    ) -> List[CandidateDraft]:
        if self.search_error:
            raise self.search_error
        self.search_kwargs = {
            "query": query,
            "count": count,
            "language": language,
            "time_range": time_range,
        }
        return self.search_results

    async def fetch_text(self, url: str, *, max_chars: int = 20_000) -> FetchedText:
        self.fetch_calls.append(url)
        error = self.fetch_errors.get(url)
        if error:
            raise error
        return fetched(self.fetch_texts.get(url, ""))

    async def aclose(self) -> None:
        self.closed = True


class FakeNotebook:
    @staticmethod
    async def get(notebook_id: str) -> SimpleNamespace:
        return SimpleNamespace(id=notebook_id)


class RecordingCandidate:
    """Fake ResearchCandidate: records saves, resolves ``get`` from memory."""

    saved_rows: List["RecordingCandidate"] = []
    existing_rows: Dict[str, "RecordingCandidate"] = {}
    counter = 0

    # Typed defaults so instances carry the schema fields the commands use.
    id: Optional[str] = None
    session_id: str = ""
    url: str = ""
    title: Optional[str] = None
    domain: str = ""
    excerpt: Optional[str] = None
    full_text: Optional[str] = None
    selected: bool = False
    already_imported: bool = False
    source_id: Optional[str] = None

    def __init__(self, **kwargs: Any) -> None:
        for key, value in kwargs.items():
            setattr(self, key, value)
        self.save_count = 0

    async def save(self) -> None:
        if self.id is None:
            RecordingCandidate.counter += 1
            self.id = f"research_candidate:{RecordingCandidate.counter}"
        RecordingCandidate.saved_rows.append(self)
        self.save_count += 1

    @classmethod
    async def get(cls, candidate_id: str) -> "RecordingCandidate":
        if candidate_id not in cls.existing_rows:
            raise NotFoundError(f"research_candidate {candidate_id} not found")
        return cls.existing_rows[candidate_id]


class RecordingSource:
    created_rows: List["RecordingSource"] = []

    id: Optional[str] = None

    def __init__(
        self, title: Any = None, asset: Any = None, full_text: Any = None
    ) -> None:
        self.title = title
        self.asset = asset
        self.full_text = full_text
        self.added_notebook: Optional[str] = None
        self.vectorize_called = False

    async def save(self) -> None:
        self.id = f"source:{len(self.created_rows) + 1}"
        RecordingSource.created_rows.append(self)

    async def add_to_notebook(self, notebook_id: str) -> None:
        self.added_notebook = notebook_id

    async def vectorize(self) -> str:
        self.vectorize_called = True
        return "command:embed-job-1"


@pytest.fixture
def backend(monkeypatch):
    """Wire the command module to fakes and reset recordings per test."""
    state = SimpleNamespace(
        client=FakeMcpClient(),
        duplicates_by_url={},
        duplicate_queries=[],
        validate_url_errors={},
    )

    async def fake_find_duplicates(url: str = "", **_kwargs: Any) -> List[Any]:
        state.duplicate_queries.append(url)
        return state.duplicates_by_url.get(url, [])

    async def fake_validate_url(url: str, provider: str = "source") -> None:
        if url in state.validate_url_errors:
            raise state.validate_url_errors[url]

    RecordingCandidate.saved_rows = []
    RecordingCandidate.existing_rows = {}
    RecordingCandidate.counter = 0
    RecordingSource.created_rows = []

    monkeypatch.setattr(research_commands, "_build_mcp_client", lambda: state.client)
    monkeypatch.setattr(
        research_commands, "find_duplicate_sources", fake_find_duplicates
    )
    monkeypatch.setattr(research_commands, "Notebook", FakeNotebook)
    monkeypatch.setattr(research_commands, "ResearchCandidate", RecordingCandidate)
    monkeypatch.setattr(research_commands, "Source", RecordingSource)
    monkeypatch.setattr(research_commands, "validate_url", fake_validate_url)
    yield state


# --------------------------------------------------------------------------- #
# research_search
# --------------------------------------------------------------------------- #


@pytest.mark.asyncio
async def test_search_persists_one_candidate_per_unique_url(backend):
    state = backend
    state.client.search_results = [
        hit("https://docs.example.com/a"),
        hit("https://blog.example.org/b"),
        hit("https://docs.example.com/a?utm_source=x", title="Duplicate"),
    ]
    state.client.fetch_texts = {"https://docs.example.com/a": "Text of page A"}
    state.client.fetch_errors = {
        "https://blog.example.org/b": McpToolError("web_scraper", "render failed")
    }

    output = await research_search_command(
        ResearchSearchInput(query="research query", notebook_id="notebook:1")
    )

    # URL 1 appears once despite the query-param variant; URL 2 failed fetching.
    assert output.success is True
    assert output.candidate_count == 2
    assert output.failed_count == 1
    assert output.query == "research query"
    assert uuid.UUID(output.session_id)  # a fresh session id
    saved = {str(row.url): row for row in RecordingCandidate.saved_rows}
    first = saved["https://docs.example.com/a"]
    assert first.full_text == "Text of page A"
    assert first.domain == "docs.example.com"
    assert first.excerpt == "A snippet"  # the search snippet wins per spec §4.4
    assert first.title == "Fetched Title"  # the page title beats the snippet title
    second = saved["https://blog.example.org/b"]
    assert second.full_text is None  # fetch reported a tool failure
    assert second.excerpt == "A snippet"  # the snippet survives a failed fetch
    assert state.client.closed is True


@pytest.mark.asyncio
async def test_search_forwards_search_parameters_to_the_client(backend):
    backend.client.search_results = []

    await research_search_command(
        ResearchSearchInput(
            query="research query",
            notebook_id="notebook:1",
            count=5,
            language="es-ES",
            time_range="week",
        )
    )

    assert backend.client.search_kwargs == {
        "query": "research query",
        "count": 5,
        "language": "es-ES",
        "time_range": "week",
    }


@pytest.mark.asyncio
async def test_search_blank_query_fails_permanently(backend):
    with pytest.raises(ValueError):
        await research_search_command(
            ResearchSearchInput(query="   ", notebook_id="notebook:1")
        )


@pytest.mark.asyncio
async def test_search_empty_hits_is_a_clean_empty_job(backend):
    backend.client.search_results = []

    output = await research_search_command(
        ResearchSearchInput(query="obscure topic", notebook_id="notebook:1")
    )

    assert output.candidate_ids == []
    assert output.candidate_count == 0
    assert output.failed_count == 0


@pytest.mark.asyncio
async def test_search_stamps_already_imported_from_duplicate_lookup(backend):
    state = backend
    state.client.search_results = [
        hit("https://docs.example.com/a"),
        hit("https://blog.example.org/b"),
    ]
    state.client.fetch_texts = {"https://docs.example.com/a": "Text A"}
    state.duplicates_by_url = {"https://docs.example.com/a": ["source:9"]}

    await research_search_command(
        ResearchSearchInput(query="again", notebook_id="notebook:1")
    )

    saved = {str(row.url): row for row in RecordingCandidate.saved_rows}
    assert saved["https://docs.example.com/a"].already_imported is True
    assert saved["https://blog.example.org/b"].already_imported is False


@pytest.mark.asyncio
async def test_search_total_transport_outage_propagates_for_retry(backend):
    """Every page failing at transport level means the orchestrator is down."""
    state = backend
    state.client.search_results = [
        hit("https://docs.example.com/a"),
        hit("https://blog.example.org/b"),
    ]
    state.client.fetch_errors = {
        "https://docs.example.com/a": ExternalServiceError("orchestrator unreachable"),
        "https://blog.example.org/b": McpToolError("web_scraper", "connection refused"),
    }

    with pytest.raises(ExternalServiceError):
        await research_search_command(
            ResearchSearchInput(query="anything", notebook_id="notebook:1")
        )
    assert RecordingCandidate.saved_rows == []  # nothing partially persisted


@pytest.mark.asyncio
async def test_search_isolated_tool_failure_completes_with_a_failed_candidate(backend):
    """One bad page among good ones is a per-candidate failure, not an outage."""
    state = backend
    state.client.search_results = [
        hit("https://docs.example.com/a"),
        hit("https://blog.example.org/b"),
    ]
    state.client.fetch_texts = {"https://blog.example.org/b": "Good page"}
    state.client.fetch_errors = {
        "https://docs.example.com/a": ExternalServiceError("request timed out")
    }

    output = await research_search_command(
        ResearchSearchInput(query="anything", notebook_id="notebook:1")
    )

    assert output.success is True
    assert output.candidate_count == 2
    assert output.failed_count == 1


class InFlightTrackingClient(FakeMcpClient):
    """Fake client whose slow fetches expose the runtime concurrency cap.

    Each fetch sleeps so calls genuinely overlap; an asyncio.Lock guards the
    in-flight counter exactly like a multi-worker fetcher would need to.
    """

    def __init__(self, *, sleep_seconds: float = 0.05) -> None:
        super().__init__()
        self._sleep_seconds = sleep_seconds
        self._lock = asyncio.Lock()
        self._in_flight = 0
        self.max_in_flight = 0

    async def fetch_text(self, url: str, *, max_chars: int = 20_000) -> FetchedText:
        self.fetch_calls.append(url)
        async with self._lock:
            self._in_flight += 1
            self.max_in_flight = max(self.max_in_flight, self._in_flight)
        try:
            await asyncio.sleep(self._sleep_seconds)
            return fetched(f"Text of {url}")
        finally:
            self._in_flight -= 1


@pytest.mark.asyncio
async def test_search_fetches_never_exceed_the_concurrency_cap(backend):
    """Behavioral guard for the bounded fan-out (spec §7): with more hits
    than the cap, the concurrent fetches must plateau exactly at 3 — not
    one (the fan-out is dead) and not more (the semaphore is gone)."""
    state = backend
    state.client = InFlightTrackingClient()
    urls = [f"https://page{i}.example.com/article" for i in range(8)]
    state.client.search_results = [hit(url) for url in urls]

    output = await research_search_command(
        ResearchSearchInput(query="fan-out", notebook_id="notebook:1")
    )

    assert output.success is True
    assert output.candidate_count == 8
    assert len(state.client.fetch_calls) == 8
    assert state.client.max_in_flight == 3


# --------------------------------------------------------------------------- #
# research_import
# --------------------------------------------------------------------------- #


def seed(candidate_id: str, **overrides: Any) -> RecordingCandidate:
    row: Dict[str, Any] = {
        "session_id": "session-1",
        "url": "https://docs.example.com/a",
        "title": None,
        "domain": "docs.example.com",
        "excerpt": "An excerpt",
        "full_text": "Full page text",
    }
    row.update(overrides)
    candidate = RecordingCandidate(**row)
    candidate.id = candidate_id
    RecordingCandidate.existing_rows[candidate_id] = candidate
    return candidate


@pytest.mark.asyncio
async def test_import_creates_a_source_and_links_the_candidate(backend):
    state = backend
    seed("research_candidate:1")
    state.duplicates_by_url["https://docs.example.com/a"] = []

    output = await research_import_command(
        ResearchImportInput(
            notebook_id="notebook:1",
            candidate_ids=["research_candidate:1"],
            embed=True,
        )
    )

    assert output.success is True
    assert output.created == 1
    assert output.failed == 0
    source = RecordingSource.created_rows[0]
    # No stored title: the URL stands in, like the link-source flow does.
    assert source.title == "https://docs.example.com/a"
    assert str(getattr(source.asset, "url", "")) == "https://docs.example.com/a"
    assert source.full_text == "Full page text"
    assert source.added_notebook == "notebook:1"
    assert source.vectorize_called is True
    candidate = RecordingCandidate.existing_rows["research_candidate:1"]
    assert candidate.selected is True
    assert candidate.source_id == "source:1"
    assert candidate.already_imported is True


@pytest.mark.asyncio
async def test_import_without_embed_does_not_vectorize(backend):
    state = backend
    seed("research_candidate:1", title="Given Title")
    state.duplicates_by_url["https://docs.example.com/a"] = []

    output = await research_import_command(
        ResearchImportInput(
            notebook_id="notebook:1",
            candidate_ids=["research_candidate:1"],
            embed=False,
        )
    )

    assert output.created == 1
    source = RecordingSource.created_rows[0]
    assert source.vectorize_called is False
    assert source.title == "Given Title"


@pytest.mark.asyncio
async def test_import_refuses_a_candidate_without_text(backend):
    seed("research_candidate:1", full_text=None)

    output = await research_import_command(
        ResearchImportInput(
            notebook_id="notebook:1", candidate_ids=["research_candidate:1"]
        )
    )

    assert output.created == 0
    assert output.failed == 1
    assert RecordingSource.created_rows == []


@pytest.mark.asyncio
async def test_import_refuses_a_candidate_with_blank_text(backend):
    seed("research_candidate:1", full_text="   ")

    output = await research_import_command(
        ResearchImportInput(
            notebook_id="notebook:1", candidate_ids=["research_candidate:1"]
        )
    )

    assert output.created == 0
    assert output.failed == 1


@pytest.mark.asyncio
async def test_import_skips_an_already_imported_url(backend):
    state = backend
    seed("research_candidate:1")
    state.duplicates_by_url["https://docs.example.com/a"] = ["source:77"]

    output = await research_import_command(
        ResearchImportInput(
            notebook_id="notebook:1", candidate_ids=["research_candidate:1"]
        )
    )

    assert output.created == 0
    assert output.failed == 1
    assert RecordingSource.created_rows == []
    candidate = RecordingCandidate.existing_rows["research_candidate:1"]
    # The fresh truth is written back so the stored flag is not stale.
    assert candidate.already_imported is True
    assert candidate.selected is False


@pytest.mark.asyncio
async def test_import_rejects_a_candidate_failing_url_validation(backend):
    state = backend
    seed("research_candidate:1")
    state.validate_url_errors["https://docs.example.com/a"] = ValueError(
        "blocked link-local address"
    )

    output = await research_import_command(
        ResearchImportInput(
            notebook_id="notebook:1", candidate_ids=["research_candidate:1"]
        )
    )

    assert output.created == 0
    assert output.failed == 1
    assert RecordingSource.created_rows == []


@pytest.mark.asyncio
async def test_import_of_a_deleted_candidate_is_permanent(backend):
    seed("research_candidate:1")
    RecordingCandidate.existing_rows.pop("research_candidate:1")

    with pytest.raises(NotFoundError):
        await research_import_command(
            ResearchImportInput(
                notebook_id="notebook:1", candidate_ids=["research_candidate:1"]
            )
        )
    assert RecordingSource.created_rows == []
