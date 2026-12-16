"""POST /embed refuses a source with no text with a 400, like
POST /sources/{id}/insights, instead of a 500, and queues nothing."""

from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi.testclient import TestClient

from open_notebook.domain.notebook import Source


@pytest.fixture
def client():
    from api.main import app

    return TestClient(app)


@pytest.mark.parametrize("full_text", [None, "", "  \n "])
def test_embed_source_without_text_returns_400_and_queues_nothing(client, full_text):
    source = Source(id="source:abc", title="Empty", full_text=full_text)
    with (
        patch(
            "api.routers.embedding.model_manager.get_embedding_model",
            new=AsyncMock(return_value=object()),
        ),
        patch("api.routers.embedding.Source.get", new=AsyncMock(return_value=source)),
        patch(
            "open_notebook.domain.notebook.submit_command", new=MagicMock()
        ) as mock_submit,
    ):
        response = client.post(
            "/api/embed", json={"item_id": "source:abc", "item_type": "source"}
        )

    assert response.status_code == 400
    assert response.json()["detail"] == "Source has no text content"
    mock_submit.assert_not_called()


def test_embed_source_with_text_is_queued(client):
    source = Source(id="source:abc", title="Full", full_text="some text")
    with (
        patch(
            "api.routers.embedding.model_manager.get_embedding_model",
            new=AsyncMock(return_value=object()),
        ),
        patch("api.routers.embedding.Source.get", new=AsyncMock(return_value=source)),
        patch(
            "open_notebook.domain.notebook.submit_command",
            new=MagicMock(return_value="command:1"),
        ) as mock_submit,
    ):
        response = client.post(
            "/api/embed", json={"item_id": "source:abc", "item_type": "source"}
        )

    assert response.status_code == 200
    assert response.json()["command_id"] == "command:1"
    mock_submit.assert_called_once_with(
        "open_notebook", "embed_source", {"source_id": "source:abc"}
    )
