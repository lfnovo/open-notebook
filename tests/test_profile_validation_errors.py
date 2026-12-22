"""A profile the model validators reject must be a 400, not a 500.

`SpeakerProfile.validate_speakers` (1 to 4 speakers, each with name, voice_id,
backstory and personality) and `EpisodeProfile.validate_segments` (3 to 20
segments) raise inside the pydantic model, on construction and, through
`ObjectModel.save()`'s strict `model_validate`, on update. The routers'
catch-all `except Exception` arm turned that into "Failed to create ...
profile" or "Failed to update ... profile" with a 500.

The database writes are mocked one level down (`repo_create` / `repo_update`)
so the update path still runs `save()` and its validation.
"""

from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi.testclient import TestClient

from open_notebook.podcasts.models import EpisodeProfile, SpeakerProfile

SPEAKER = {"name": "Ava", "voice_id": "v", "backstory": "b", "personality": "p"}


@pytest.fixture
def client():
    from api.main import app

    return TestClient(app, raise_server_exceptions=False)


@pytest.mark.parametrize(
    "speakers,message",
    [
        ([], "Must have between 1 and 4 speakers"),
        ([SPEAKER] * 5, "Must have between 1 and 4 speakers"),
        (
            [{"name": "Ava", "voice_id": "v"}],
            "Speaker missing required field: backstory",
        ),
    ],
    ids=["no-speakers", "five-speakers", "missing-field"],
)
@pytest.mark.parametrize("method", ["post", "put"])
def test_invalid_speakers_return_400(client, method, speakers, message):
    url = (
        "/api/speaker-profiles"
        if method == "post"
        else "/api/speaker-profiles/speaker_profile:1"
    )
    stored = SpeakerProfile(id="speaker_profile:1", name="ava", speakers=[SPEAKER])
    with (
        patch(
            "api.routers.speaker_profiles._speaker_profile_named",
            new_callable=AsyncMock,
            return_value=False,
        ),
        patch(
            "api.routers.speaker_profiles.SpeakerProfile.get",
            new_callable=AsyncMock,
            return_value=stored,
        ),
        patch(
            "open_notebook.domain.base.repo_create", new_callable=AsyncMock
        ) as create,
        patch(
            "open_notebook.domain.base.repo_update", new_callable=AsyncMock
        ) as update,
    ):
        response = client.request(
            method, url, json={"name": "ava", "speakers": speakers}
        )

    assert response.status_code == 400
    assert response.json()["detail"] == f"Invalid speaker profile: {message}"
    create.assert_not_called()
    update.assert_not_called()


@pytest.mark.parametrize("num_segments", [2, 21])
@pytest.mark.parametrize("method", ["post", "put"])
def test_invalid_num_segments_return_400(client, method, num_segments):
    url = (
        "/api/episode-profiles"
        if method == "post"
        else "/api/episode-profiles/episode_profile:1"
    )
    stored = EpisodeProfile(
        id="episode_profile:1", name="daily", default_briefing="Summarise the day."
    )
    speaker = MagicMock(id="speaker_profile:1")
    speaker.name = "ava"
    body = {
        "name": "daily",
        "speaker_config": "speaker_profile:1",
        "default_briefing": "Summarise the day.",
        "num_segments": num_segments,
    }
    with (
        patch(
            "api.routers.episode_profiles._episode_profile_named",
            new_callable=AsyncMock,
            return_value=False,
        ),
        patch(
            "api.routers.episode_profiles._resolve_speaker_config",
            new_callable=AsyncMock,
            return_value=speaker,
        ),
        patch(
            "api.routers.episode_profiles.EpisodeProfile.get",
            new_callable=AsyncMock,
            return_value=stored,
        ),
        patch(
            "open_notebook.domain.base.repo_create", new_callable=AsyncMock
        ) as create,
        patch(
            "open_notebook.domain.base.repo_update", new_callable=AsyncMock
        ) as update,
    ):
        response = client.request(method, url, json=body)

    assert response.status_code == 400
    assert response.json()["detail"] == (
        "Invalid episode profile: Number of segments must be between 3 and 20"
    )
    create.assert_not_called()
    update.assert_not_called()
