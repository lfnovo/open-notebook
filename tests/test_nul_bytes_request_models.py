"""A NUL byte in the remaining free-text request models is rejected before any
write (#1775).

Follow-up to notes (#1767) and sources (#1558). SurrealDB stores a string
holding a NUL byte but then cannot serialize the record back, so one bad write
breaks every later read of that table. Notebooks, transformations, default
prompt, speaker profiles and episode profiles now refuse one with a 422.
"""

from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from api.models import (
    DefaultPromptUpdate,
    NotebookCreate,
    NotebookUpdate,
    TransformationCreate,
    TransformationUpdate,
)
from open_notebook.domain.notebook import Notebook
from open_notebook.domain.transformation import DefaultPrompts, Transformation
from open_notebook.podcasts.models import EpisodeProfile, SpeakerProfile

NUL_TEXT = "page one\x00page two"

SPEAKER = {
    "name": "Host",
    "voice_id": "v1",
    "backstory": "Curious",
    "personality": "Calm",
}

EPISODE = {
    "name": "Daily",
    "description": "Short daily episode",
    "speaker_config": "speaker_profile:abc",
    "default_briefing": "Summarize the sources",
}


@pytest.fixture
def client():
    from api.main import app

    return TestClient(app)


# Request model validation


@pytest.mark.parametrize("field", ["name", "description"])
def test_notebook_create_rejects_nul_byte(field):
    with pytest.raises(ValidationError, match="NUL byte"):
        NotebookCreate(**{"name": "Notebook", "description": "Notes", field: NUL_TEXT})


@pytest.mark.parametrize("field", ["name", "description"])
def test_notebook_update_rejects_nul_byte(field):
    with pytest.raises(ValidationError, match="NUL byte"):
        NotebookUpdate(**{field: NUL_TEXT})


@pytest.mark.parametrize("field", ["name", "title", "description", "prompt"])
def test_transformation_create_rejects_nul_byte(field):
    data = {
        "name": "Summarize",
        "title": "Summary",
        "description": "Summarizes text",
        "prompt": "Summarize this",
        field: NUL_TEXT,
    }

    with pytest.raises(ValidationError, match="NUL byte"):
        TransformationCreate(**data)


@pytest.mark.parametrize("field", ["name", "title", "description", "prompt"])
def test_transformation_update_rejects_nul_byte(field):
    with pytest.raises(ValidationError, match="NUL byte"):
        TransformationUpdate(**{field: NUL_TEXT})


def test_default_prompt_update_rejects_nul_byte():
    with pytest.raises(ValidationError, match="NUL byte"):
        DefaultPromptUpdate(transformation_instructions=NUL_TEXT)


def test_request_models_accept_text_without_nul_byte():
    text = "page one\n\tpage two"

    assert NotebookCreate(name="Notebook", description=text).description == text
    assert NotebookUpdate(name=text, description=text).name == text
    assert (
        TransformationCreate(
            name="Summarize", title="Summary", description=text, prompt=text
        ).prompt
        == text
    )
    assert TransformationUpdate(name=text, title=text, prompt=text).prompt == text
    assert (
        DefaultPromptUpdate(
            transformation_instructions=text
        ).transformation_instructions
        == text
    )


# API endpoints: 422 and nothing written


def test_create_notebook_with_nul_byte_is_not_saved(client):
    with patch.object(Notebook, "save", AsyncMock()) as save:
        response = client.post("/api/notebooks", json={"name": NUL_TEXT})

    assert response.status_code == 422
    assert "NUL byte" in response.text
    save.assert_not_awaited()


def test_update_notebook_with_nul_byte_is_not_saved(client):
    notebook = Notebook(id="notebook:abc", name="Notebook", description="Notes")

    with (
        patch.object(Notebook, "get", AsyncMock(return_value=notebook)),
        patch.object(Notebook, "save", AsyncMock()) as save,
    ):
        response = client.put("/api/notebooks/notebook:abc", json={"name": NUL_TEXT})

    assert response.status_code == 422
    assert "NUL byte" in response.text
    save.assert_not_awaited()


def test_create_transformation_with_nul_byte_is_not_saved(client):
    payload = {
        "name": "Summarize",
        "title": "Summary",
        "description": "Summarizes text",
        "prompt": NUL_TEXT,
    }

    with patch.object(Transformation, "save", AsyncMock()) as save:
        response = client.post("/api/transformations", json=payload)

    assert response.status_code == 422
    assert "NUL byte" in response.text
    save.assert_not_awaited()


def test_update_transformation_with_nul_byte_is_not_saved(client):
    transformation = Transformation(
        id="transformation:abc",
        name="Summarize",
        title="Summary",
        description="Summarizes text",
        prompt="Summarize this",
        apply_default=False,
    )

    with (
        patch.object(Transformation, "get", AsyncMock(return_value=transformation)),
        patch.object(Transformation, "save", AsyncMock()) as save,
    ):
        response = client.put(
            "/api/transformations/transformation:abc", json={"prompt": NUL_TEXT}
        )

    assert response.status_code == 422
    assert "NUL byte" in response.text
    save.assert_not_awaited()


def test_update_default_prompt_with_nul_byte_is_not_saved(client):
    prompts = SimpleNamespace(
        transformation_instructions="Keep it short", update=AsyncMock()
    )

    with patch.object(DefaultPrompts, "get_instance", AsyncMock(return_value=prompts)):
        response = client.put(
            "/api/transformations/default-prompt",
            json={"transformation_instructions": NUL_TEXT},
        )

    assert response.status_code == 422
    assert "NUL byte" in response.text
    prompts.update.assert_not_awaited()


@pytest.mark.parametrize(
    "data",
    [
        {"name": NUL_TEXT, "speakers": [SPEAKER]},
        {"name": "Host", "speakers": [{**SPEAKER, "backstory": NUL_TEXT}]},
    ],
    ids=["name", "speaker-backstory"],
)
def test_create_speaker_profile_with_nul_byte_is_not_saved(client, data):
    with patch.object(SpeakerProfile, "save", AsyncMock()) as save:
        response = client.post("/api/speaker-profiles", json=data)

    assert response.status_code == 422
    assert "NUL byte" in response.text
    save.assert_not_awaited()


@pytest.mark.parametrize(
    "field",
    [
        "name",
        "description",
        "speaker_config",
        "outline_llm",
        "transcript_llm",
        "language",
        "default_briefing",
    ],
)
def test_create_episode_profile_with_nul_byte_is_not_saved(client, field):
    with patch.object(EpisodeProfile, "save", AsyncMock()) as save:
        response = client.post(
            "/api/episode-profiles", json={**EPISODE, field: NUL_TEXT}
        )

    assert response.status_code == 422
    assert "NUL byte" in response.text
    save.assert_not_awaited()


def test_contains_nul_byte_is_iterative_and_cycle_safe():
    from open_notebook.utils.nul_bytes import contains_nul_byte

    nested: list = [NUL_TEXT]
    for _ in range(5000):
        nested = [nested]
    assert contains_nul_byte(nested) is True

    cyclic: list = []
    cyclic.append(cyclic)
    assert contains_nul_byte(cyclic) is False
