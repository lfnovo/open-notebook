"""A blank note content or notebook name on update must be a 400, not a 500.

`Note.content_must_not_be_empty` and `Notebook.name_must_not_be_empty` raise
`InvalidInputError`. On create the model constructor raises it and the API
answers 400. On update the routers assign the field and call `save()`, whose
strict `model_validate` raises it again; `ObjectModel.save()` wrapped it in
`DatabaseOperationError`, which the global handler answers with a 500.

The database write is mocked one level down (`repo_update`) so `save()` and its
validation still run.
"""

from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient

from open_notebook.domain.notebook import Note, Notebook


@pytest.fixture
def client():
    from api.main import app

    return TestClient(app, raise_server_exceptions=False)


def test_blank_note_content_on_update_returns_400(client):
    stored = Note(id="note:1", title="t", content="text", note_type="human")
    with (
        patch(
            "api.routers.notes.Note.get", new_callable=AsyncMock, return_value=stored
        ),
        patch(
            "open_notebook.domain.base.repo_update", new_callable=AsyncMock
        ) as update,
    ):
        response = client.put("/api/notes/note:1", json={"content": "   "})

    assert response.status_code == 400
    assert response.json()["detail"] == "Note content cannot be empty"
    update.assert_not_called()


def test_blank_notebook_name_on_update_returns_400(client):
    stored = Notebook(id="notebook:1", name="n", description="")
    with (
        patch(
            "api.routers.notebooks.Notebook.get",
            new_callable=AsyncMock,
            return_value=stored,
        ),
        patch(
            "open_notebook.domain.base.repo_update", new_callable=AsyncMock
        ) as update,
    ):
        response = client.put("/api/notebooks/notebook:1", json={"name": "   "})

    assert response.status_code == 400
    assert response.json()["detail"] == "Notebook name cannot be empty"
    update.assert_not_called()
