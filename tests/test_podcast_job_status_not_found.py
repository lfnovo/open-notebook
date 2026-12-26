"""GET /api/podcasts/jobs/{job_id} answers 404 for an unknown job (#1776).

surreal_commands.get_command_status raises ValueError("Command <id> not found")
when the command table has no row for the id. PodcastService maps exactly that
error to NotFoundError (404); any other failure stays a generic 500.
"""

from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient

SECRET = "connection to db-primary-7f3a.internal:5432 refused"


@pytest.fixture
def client():
    from api.main import app

    return TestClient(app, raise_server_exceptions=False)


def test_unknown_job_returns_404(client):
    not_found = ValueError("Command command:missing not found")
    with patch(
        "api.podcast_service.get_command_status",
        new=AsyncMock(side_effect=not_found),
    ):
        response = client.get("/api/podcasts/jobs/command:missing")

    assert response.status_code == 404
    assert response.json()["detail"] == "Podcast job command:missing not found"


def test_real_failure_still_returns_generic_500(client):
    with patch(
        "api.podcast_service.get_command_status",
        new=AsyncMock(side_effect=RuntimeError(SECRET)),
    ):
        response = client.get("/api/podcasts/jobs/command:missing")

    assert response.status_code == 500
    assert SECRET not in response.text
    assert response.json()["detail"] == "Failed to get job status"


@pytest.mark.asyncio
async def test_other_value_error_stays_500():
    from fastapi import HTTPException

    from api.podcast_service import PodcastService

    with patch(
        "api.podcast_service.get_command_status",
        new=AsyncMock(side_effect=ValueError("unexpected status value")),
    ):
        with pytest.raises(HTTPException) as exc_info:
            await PodcastService.get_job_status("command:abc")

    assert exc_info.value.status_code == 500
    assert exc_info.value.detail == "Failed to get job status"
