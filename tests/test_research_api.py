"""API tests for the web research endpoints (offline).

The router is exercised through TestClient; both job submissions are faked at
``CommandService`` and the candidate loader at the domain class, so no DB and
no MCP are involved. Contract per deep-research spec §4.3.
"""

from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi.testclient import TestClient
from surreal_commands import CommandStatus

from api.models import (
    ResearchCandidateResponse,
    ResearchCandidatesResponse,
)
from open_notebook.domain.research import ResearchCandidate, fetch_status


@pytest.fixture
def client():
    """Test client after conftest has prepared the environment."""
    from api.main import app

    return TestClient(app)


def candidate_row(full_text, *, already_imported=False):
    return SimpleNamespace(
        id="research_candidate:1",
        url="https://docs.example.com/page",
        title="Example Page",
        domain="docs.example.com",
        excerpt="An excerpt",
        full_text=full_text,
        already_imported=already_imported,
    )


@pytest.fixture
def submitted(monkeypatch):
    """Fake CommandService.submit_command_job; returns a deterministic job id."""
    fake = AsyncMock(return_value="command:job-1")
    monkeypatch.setattr("api.command_service.CommandService.submit_command_job", fake)
    return fake


class TestSubmitSearch:
    def test_returns_201_with_a_job_id(self, client, submitted):
        response = client.post(
            "/api/research/search",
            json={"query": "rag pipelines", "notebook_id": "notebook:1", "count": 5},
        )

        assert response.status_code == 201
        assert response.json() == {"job_id": "command:job-1", "status": "queued"}
        submitted.assert_awaited_once()
        args = submitted.await_args.args
        assert args[:2] == ("open_notebook", "research_search")
        assert args[2]["query"] == "rag pipelines"
        assert args[2]["notebook_id"] == "notebook:1"
        assert args[2]["count"] == 5

    def test_validates_the_body(self, client, submitted):
        blank_query = client.post(
            "/api/research/search", json={"query": "", "notebook_id": "notebook:1"}
        )
        assert blank_query.status_code == 422

        count_above_tool_cap = client.post(
            "/api/research/search",
            json={"query": "q", "notebook_id": "notebook:1", "count": 50},
        )
        assert count_above_tool_cap.status_code == 422

        missing_notebook = client.post(
            "/api/research/search", json={"query": "rag pipelines"}
        )
        assert missing_notebook.status_code == 422

    def test_propagates_typed_errors(self, client, monkeypatch):
        from open_notebook.exceptions import InvalidInputError

        async def broken_submit(*args, **kwargs):
            raise InvalidInputError("Command input contains a NUL byte")

        monkeypatch.setattr(
            "api.command_service.CommandService.submit_command_job", broken_submit
        )
        response = client.post(
            "/api/research/search",
            json={"query": "bad\x00query", "notebook_id": "notebook:1"},
        )
        # InvalidInputError maps to HTTP 400 via the global handlers.
        assert response.status_code == 400


class TestSubmitImport:
    def test_returns_202_with_a_job_id(self, client, submitted):
        response = client.post(
            "/api/research/import",
            json={
                "notebook_id": "notebook:1",
                "candidate_ids": ["research_candidate:1"],
                "embed": True,
            },
        )

        assert response.status_code == 202
        assert response.json() == {"job_id": "command:job-1", "status": "queued"}
        args = submitted.await_args.args
        assert args[:2] == ("open_notebook", "research_import")
        assert args[2]["candidate_ids"] == ["research_candidate:1"]

    def test_requires_at_least_one_candidate(self, client, submitted):
        response = client.post(
            "/api/research/import",
            json={"notebook_id": "notebook:1", "candidate_ids": []},
        )
        assert response.status_code == 422


class TestCandidatesPoll:
    def _status_for(self, status: str, result):
        fake = AsyncMock(
            return_value={"job_id": "command:job-1", "status": status, "result": result}
        )
        return fake

    def test_lists_candidates_of_a_completed_job(self, client, monkeypatch):
        monkeypatch.setattr(
            "api.command_service.CommandService.get_command_status",
            self._status_for(
                "completed",
                {
                    "query": "rag pipelines",
                    "candidate_ids": ["research_candidate:1"],
                },
            ),
        )
        rows = [
            candidate_row("Extracted page text"),
            candidate_row(None),
            candidate_row("", already_imported=True),
        ]

        async def fake_get_by_ids(ids):
            assert ids == ["research_candidate:1"]
            return rows

        monkeypatch.setattr(
            ResearchCandidate, "get_by_ids", staticmethod(fake_get_by_ids)
        )

        response = client.get("/api/research/candidates/command:job-1")

        assert response.status_code == 200
        payload = response.json()
        assert payload["query"] == "rag pipelines"
        assert payload["status"] == "completed"
        statuses = [c["fetch_status"] for c in payload["candidates"]]
        assert statuses == ["ok", "failed", "empty"]  # derived from the stored text
        imported = payload["candidates"][2]
        assert imported["already_imported"] is True
        assert imported["domain"] == "docs.example.com"
        assert imported["title"] == "Example Page"

    def test_polls_a_running_job_with_no_candidates_yet(self, client, monkeypatch):
        monkeypatch.setattr(
            "api.command_service.CommandService.get_command_status",
            self._status_for("running", None),
        )

        response = client.get("/api/research/candidates/command:job-1")

        assert response.status_code == 200
        assert response.json() == {"query": None, "status": "running", "candidates": []}

    @pytest.mark.parametrize(
        ("enum_status", "expected"),
        [
            (CommandStatus.NEW, "new"),
            (CommandStatus.RUNNING, "running"),
            (CommandStatus.COMPLETED, "completed"),
            (CommandStatus.FAILED, "failed"),
            (CommandStatus.CANCELED, "canceled"),
        ],
    )
    def test_status_is_the_bare_enum_value(
        self, client, monkeypatch, enum_status, expected
    ):
        """CommandService ships the raw ``CommandStatus`` enum; the poll payload
        must carry its bare value (no ``CommandStatus.`` prefix), or the
        frontend polling set never matches and the dialog never resolves."""
        monkeypatch.setattr(
            "api.command_service.CommandService.get_command_status",
            self._status_for(enum_status, None),
        )

        response = client.get("/api/research/candidates/command:job-1")

        assert response.status_code == 200
        payload = response.json()
        assert payload["status"] == expected
        assert "CommandStatus." not in payload["status"]

    def test_unknown_job_is_404(self, client, monkeypatch):
        monkeypatch.setattr(
            "api.command_service.CommandService.get_command_status",
            self._status_for("unknown", None),
        )

        response = client.get("/api/research/candidates/command:does-not-exist")

        assert response.status_code == 404
        assert "not found" in response.json()["detail"]


def test_fetch_status_derivation():
    """The ok | empty | failed mapping mirrors the stored text contract."""
    assert fetch_status("text") == "ok"
    assert fetch_status("") == "empty"
    assert fetch_status("   ") == "empty"
    assert fetch_status(None) == "failed"


def test_candidates_response_model_shape():
    """Contract reminder: the poll payload keeps the §4.3 field names."""
    payload = ResearchCandidatesResponse(
        query="q",
        status="completed",
        candidates=[
            ResearchCandidateResponse(
                id="research_candidate:1",
                url="https://example.com/x",
                title=None,
                domain="example.com",
                excerpt=None,
                already_imported=False,
                fetch_status="ok",
            )
        ],
    )
    assert payload.candidates[0].model_dump()["fetch_status"] == "ok"
