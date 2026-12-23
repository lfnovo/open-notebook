"""A NUL byte in a note must be rejected before anything is written (#1767).

SurrealDB stores a record holding a NUL byte but then fails to serialize it.
The save answers with an error, yet the row is there, and from then on
`GET /api/notes` fails and the note can't be read, repaired or deleted.
"""

from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from api.models import NoteCreate, NoteUpdate
from open_notebook.domain.notebook import Note, Source, SourceInsight
from open_notebook.exceptions import InvalidInputError

NUL_TEXT = "page one\x00page two"


@pytest.fixture
def client():
    from api.main import app

    return TestClient(app)


@pytest.fixture
def database():
    """Stands in for SurrealDB, and shows what would have been written."""
    row = [{"id": "note:abc"}]
    with (
        patch(
            "open_notebook.domain.base.repo_create", AsyncMock(return_value=row)
        ) as create,
        patch(
            "open_notebook.domain.base.repo_update", AsyncMock(return_value=row)
        ) as update,
        patch("open_notebook.domain.notebook.submit_command", return_value="command:1"),
    ):
        yield SimpleNamespace(create=create, update=update)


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


@pytest.mark.asyncio
@pytest.mark.parametrize("field", ["title", "content"])
async def test_saving_a_new_note_with_nul_byte_writes_nothing(database, field):
    note = Note(**{"title": "hi", "content": "hi", field: NUL_TEXT})

    with pytest.raises(InvalidInputError, match="NUL byte"):
        await note.save()

    database.create.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize("field", ["title", "content"])
async def test_saving_a_changed_note_with_nul_byte_writes_nothing(database, field):
    note = Note(id="note:abc", title="hi", content="good text")
    setattr(note, field, NUL_TEXT)

    with pytest.raises(InvalidInputError, match="NUL byte"):
        await note.save()

    database.update.assert_not_awaited()


def test_insight_with_nul_byte_is_not_saved_as_note(client, database):
    insight = SourceInsight(insight_type="Summary", content=NUL_TEXT)

    with (
        patch(
            "api.routers.insights.SourceInsight.get", AsyncMock(return_value=insight)
        ),
        patch.object(
            SourceInsight, "get_source", AsyncMock(return_value=Source(title="Paper"))
        ),
    ):
        response = client.post("/api/insights/source_insight:abc/save-as-note", json={})

    assert response.status_code == 400
    assert "NUL byte" in response.text
    database.create.assert_not_awaited()


def test_nul_byte_in_generated_title_does_not_cost_the_note(client, database):
    graph = SimpleNamespace(ainvoke=AsyncMock(return_value={"output": "A \x00title"}))

    with patch("open_notebook.graphs.prompt.graph", graph):
        response = client.post(
            "/api/notes", json={"content": "good text", "note_type": "ai"}
        )

    assert response.status_code == 200
    written = database.create.await_args.args[1]
    assert (written["title"], written["content"]) == ("A title", "good text")
