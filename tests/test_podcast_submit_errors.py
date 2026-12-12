"""A bad podcast generation request answers 404 or 400, not a generic 500.

`PodcastService.submit_generation_job` turns any error that is not an
`OpenNotebookError` into a 500 "Failed to submit podcast generation job", so a
missing profile or missing content has to be raised as a typed error to reach
the client as what it is.
"""

from unittest.mock import AsyncMock, Mock, patch

import pytest
from fastapi.testclient import TestClient

GENERATE_BODY = {
    "episode_profile": "Deep Dive",
    "speaker_profile": "Tech Experts",
    "episode_name": "Episode 1",
    "content": "some content",
}


@pytest.fixture
def client():
    from api.main import app

    return TestClient(app, raise_server_exceptions=False)


def _profiles(episode_profile, speaker_profile):
    return (
        patch(
            "api.podcast_service.EpisodeProfile.get_by_name",
            new=AsyncMock(return_value=episode_profile),
        ),
        patch(
            "api.podcast_service.SpeakerProfile.resolve",
            new=AsyncMock(return_value=speaker_profile),
        ),
    )


def test_unknown_episode_profile_returns_404(client):
    episode_patch, speaker_patch = _profiles(None, Mock())
    with episode_patch, speaker_patch:
        response = client.post("/api/podcasts/generate", json=GENERATE_BODY)

    assert response.status_code == 404
    assert response.json()["detail"] == "Episode profile 'Deep Dive' not found"


def test_unknown_speaker_profile_returns_404(client):
    episode_patch, speaker_patch = _profiles(Mock(), None)
    with episode_patch, speaker_patch:
        response = client.post("/api/podcasts/generate", json=GENERATE_BODY)

    assert response.status_code == 404
    assert response.json()["detail"] == "Speaker profile 'Tech Experts' not found"


def test_missing_content_returns_400(client):
    episode_profile = Mock(outline_llm="model:a", transcript_llm="model:b")
    speaker_profile = Mock(voice_model="model:c")
    episode_patch, speaker_patch = _profiles(episode_profile, speaker_profile)
    body = {key: value for key, value in GENERATE_BODY.items() if key != "content"}
    with episode_patch, speaker_patch:
        response = client.post("/api/podcasts/generate", json=body)

    message = "Content is required - provide either content or notebook_id"
    assert response.status_code == 400
    assert response.json()["detail"] == message
