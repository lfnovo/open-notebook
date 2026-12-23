"""A NUL byte in a note must be rejected before anything is written (#1767).

SurrealDB stores a record holding a NUL byte but then fails to serialize it.
The save answers with an error, yet the row is there, and from then on
`GET /api/notes` fails and the note can't be read, repaired or deleted.
"""

from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from api.models import NoteCreate, NoteUpdate
from open_notebook.domain.notebook import Note

NUL_TEXT = "page one\x00page two"


@pytest.fixture
def client():
    from api.main import app

    return TestClient(app)


@pytest.mark.parametrize("field", ["title", "content"])
def test_note_create_rejects_nul_byte(field):
    data = {"title": "hi", "content": "hi", field: NUL_TEXT}

    with pytest.raises(ValidationError, match="NUL byte"):
        NoteCreate(**data)


@pytest.mark.parametrize("field", ["title", "content"])
def test_note_update_rejects_nul_byte(field):
    with pytest.raises(ValidationError, match="NUL byte"):
        NoteUpdate(**{field: NUL_TEXT})


def test_note_models_accept_text_without_nul_byte():
    text = "page one\n\tpage two"

    assert NoteCreate(content=text).content == text
    assert NoteUpdate(content=text).content == text


@pytest.mark.parametrize("field", ["title", "content"])
def test_create_request_with_nul_byte_is_not_saved(client, field):
    data = {"title": "hi", "content": "hi", "note_type": "human", field: NUL_TEXT}

    with patch.object(Note, "save", AsyncMock(return_value=None)) as save:
        response = client.post("/api/notes", json=data)

    assert response.status_code == 422
    assert "NUL byte" in response.text
    save.assert_not_awaited()


@pytest.mark.parametrize("field", ["title", "content"])
def test_update_request_with_nul_byte_is_not_saved(client, field):
    note = Note(title="hi", content="good text", note_type="human")

    with (
        patch("api.routers.notes.Note.get", AsyncMock(return_value=note)),
        patch.object(Note, "save", AsyncMock(return_value=None)) as save,
    ):
        response = client.put("/api/notes/note:abc", json={field: NUL_TEXT})

    assert response.status_code == 422
    assert "NUL byte" in response.text
    save.assert_not_awaited()
