from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient


@pytest.fixture
def client():
    from api.main import app

    return TestClient(app, raise_server_exceptions=False)


def test_get_job_status_returns_404_when_command_not_found(client):
    with patch(
        "api.podcast_service.get_command_status",
        new=AsyncMock(side_effect=ValueError("Command command:missing not found")),
    ):
        response = client.get("/api/podcasts/jobs/command:missing")

    assert response.status_code == 404
    assert response.json()["detail"] == "Job not found"


def test_get_job_status_returns_404_when_command_status_is_none(client):
    with patch(
        "api.podcast_service.get_command_status",
        new=AsyncMock(return_value=None),
    ):
        response = client.get("/api/podcasts/jobs/command:missing")

    assert response.status_code == 404
    assert response.json()["detail"] == "Job not found"


def test_get_job_status_returns_500_on_unexpected_error(client):
    secret = "db-primary-7f3a.internal:5432 refused"
    with patch(
        "api.podcast_service.get_command_status",
        new=AsyncMock(side_effect=RuntimeError(secret)),
    ):
        response = client.get("/api/podcasts/jobs/command:abc")

    assert response.status_code == 500
    assert response.json()["detail"] == "Failed to get job status"
    assert secret not in response.text


def test_get_job_status_returns_200_for_existing_job(client):
    fake_status = SimpleNamespace(
        status="running",
        result=None,
        error_message=None,
        created="2026-12-29T12:00:00Z",
        updated="2026-12-29T12:01:00Z",
        progress=50,
    )
    with patch(
        "api.podcast_service.get_command_status",
        new=AsyncMock(return_value=fake_status),
    ):
        response = client.get("/api/podcasts/jobs/command:abc")

    assert response.status_code == 200
    assert response.json() == {
        "job_id": "command:abc",
        "status": "running",
        "result": None,
        "error_message": None,
        "created": "2026-12-29T12:00:00Z",
        "updated": "2026-12-29T12:01:00Z",
        "progress": 50,
    }
