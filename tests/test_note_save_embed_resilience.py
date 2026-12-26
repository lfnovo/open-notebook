"""Embedding is best-effort on note save and required on explicit submission."""

from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient

from open_notebook.domain.notebook import Note


@pytest.fixture
def client():
    from api.main import app

    return TestClient(app)


class TestNoteSaveEmbedResilience:
    @pytest.mark.asyncio
    async def test_save_does_not_raise_when_submission_fails(self):
        note = Note(title="Test", content="some content")
        with (
            patch(
                "open_notebook.domain.base.ObjectModel.save",
                new=AsyncMock(),
            ),
            patch(
                "open_notebook.domain.notebook.submit_command",
                side_effect=RuntimeError("job queue is down"),
            ),
        ):
            object.__setattr__(note, "id", "note:abc123")
            command_id = await note.save()

        assert command_id is None

    @pytest.mark.asyncio
    async def test_save_still_calls_super_save_before_attempting_submission(self):
        """The note's core save must happen (and succeed) regardless of
        whether the embedding submission afterward fails."""
        note = Note(title="Test", content="some content")
        with (
            patch(
                "open_notebook.domain.base.ObjectModel.save",
                new=AsyncMock(),
            ) as mock_super_save,
            patch(
                "open_notebook.domain.notebook.submit_command",
                side_effect=RuntimeError("job queue is down"),
            ),
        ):
            object.__setattr__(note, "id", "note:abc123")
            await note.save()

        mock_super_save.assert_awaited_once()

    @pytest.mark.asyncio
    async def test_save_returns_command_id_on_success(self):
        note = Note(title="Test", content="some content")
        with (
            patch("open_notebook.domain.base.ObjectModel.save", new=AsyncMock()),
            patch(
                "open_notebook.domain.notebook.submit_command",
                return_value="command:xyz789",
            ),
        ):
            object.__setattr__(note, "id", "note:abc123")
            command_id = await note.save()

        assert command_id == "command:xyz789"

    @pytest.mark.asyncio
    @pytest.mark.parametrize("command_id", [None, ""])
    async def test_save_returns_none_when_submission_has_no_id(self, command_id):
        note = Note(id="note:abc123", content="some content")
        with (
            patch("open_notebook.domain.base.ObjectModel.save"),
            patch(
                "open_notebook.domain.notebook.submit_command", return_value=command_id
            ) as submit,
        ):
            assert await note.save() is None

        submit.assert_called_once()

    @pytest.mark.asyncio
    async def test_save_returns_none_when_no_content(self):
        note = Note(title="Test", content=None)
        with (
            patch("open_notebook.domain.base.ObjectModel.save", new=AsyncMock()),
            patch("open_notebook.domain.notebook.submit_command") as mock_submit,
        ):
            object.__setattr__(note, "id", "note:abc123")
            command_id = await note.save()

        assert command_id is None
        mock_submit.assert_not_called()


class TestEmbeddingEndpointNoteBranch:
    """api/routers/embedding.py: POST /api/embed with item_type=note."""

    def test_returns_500_when_submission_fails_with_content(self, client):
        note = Note(title="Test", content="some content")
        object.__setattr__(note, "id", "note:abc123")

        with (
            patch("api.routers.embedding.Note.get", new=AsyncMock(return_value=note)),
            patch(
                "open_notebook.domain.notebook.submit_command",
                side_effect=RuntimeError("job queue is down"),
            ),
            patch(
                "open_notebook.ai.models.model_manager.get_embedding_model",
                new=AsyncMock(return_value=object()),
            ),
        ):
            response = client.post(
                "/api/embed",
                json={
                    "item_id": "note:abc123",
                    "item_type": "note",
                    "async_processing": False,
                },
            )

        assert response.status_code == 500
        assert response.json()["detail"] == "Failed to submit note embedding job"

    def test_succeeds_when_submission_works(self, client):
        note = Note(title="Test", content="some content")
        object.__setattr__(note, "id", "note:abc123")

        with (
            patch("api.routers.embedding.Note.get", new=AsyncMock(return_value=note)),
            patch.object(Note, "save") as save,
            patch("open_notebook.domain.base.ObjectModel.save") as persist,
            patch(
                "open_notebook.domain.notebook.submit_command",
                return_value="command:abc123",
            ) as submit,
            patch(
                "open_notebook.ai.models.model_manager.get_embedding_model",
                new=AsyncMock(return_value=object()),
            ),
        ):
            response = client.post(
                "/api/embed",
                json={
                    "item_id": "note:abc123",
                    "item_type": "note",
                    "async_processing": False,
                },
            )

        assert response.status_code == 200
        body = response.json()
        assert body["success"] is True
        assert body["command_id"] == "command:abc123"
        save.assert_not_called()
        persist.assert_not_called()
        submit.assert_called_once_with(
            "open_notebook", "embed_note", {"note_id": "note:abc123"}
        )

    def test_succeeds_with_no_command_id_when_note_has_no_content(self, client):
        note = Note(title="Test", content=None)
        object.__setattr__(note, "id", "note:abc123")

        with (
            patch("api.routers.embedding.Note.get", new=AsyncMock(return_value=note)),
            patch("open_notebook.domain.notebook.submit_command") as submit,
            patch(
                "open_notebook.ai.models.model_manager.get_embedding_model",
                new=AsyncMock(return_value=object()),
            ),
        ):
            response = client.post(
                "/api/embed",
                json={
                    "item_id": "note:abc123",
                    "item_type": "note",
                    "async_processing": False,
                },
            )

        assert response.status_code == 200
        body = response.json()
        assert body["success"] is True
        assert body["command_id"] is None
        submit.assert_not_called()
