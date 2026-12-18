"""POST /embed validates items before queuing jobs for either flag value."""

from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi.testclient import TestClient

from api.models import EmbedRequest
from api.routers.embedding import embed_content
from open_notebook.domain.notebook import Note, Source
from open_notebook.exceptions import InvalidInputError, NotFoundError


@pytest.fixture
def client():
    from api.main import app

    return TestClient(app)


@pytest.mark.parametrize("async_processing", [True, False])
@pytest.mark.parametrize("full_text", [None, "", "  \n "])
def test_embed_source_without_text_returns_400_and_queues_nothing(
    client, full_text, async_processing
):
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
            "/api/embed",
            json={
                "item_id": "source:abc",
                "item_type": "source",
                "async_processing": async_processing,
            },
        )

    assert response.status_code == 400
    assert response.json()["detail"] == "Source has no text content"
    mock_submit.assert_not_called()


@pytest.mark.parametrize("async_processing", [True, False])
@pytest.mark.parametrize("item_type", ["source", "note"])
def test_embed_missing_item_returns_400_and_queues_nothing(
    client, item_type, async_processing
):
    with (
        patch(
            "api.routers.embedding.model_manager.get_embedding_model",
            new=AsyncMock(return_value=object()),
        ),
        patch(
            f"api.routers.embedding.{item_type.capitalize()}.get",
            new=AsyncMock(side_effect=NotFoundError("not found")),
        ),
        patch(
            "open_notebook.domain.notebook.submit_command", new=MagicMock()
        ) as mock_submit,
    ):
        response = client.post(
            "/api/embed",
            json={
                "item_id": f"{item_type}:gone",
                "item_type": item_type,
                "async_processing": async_processing,
            },
        )

    assert response.status_code == 400
    assert response.json()["detail"] == f"{item_type} not found"
    mock_submit.assert_not_called()


@pytest.mark.parametrize("async_processing", [True, False])
def test_embed_source_with_text_is_queued(client, async_processing):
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
            "/api/embed",
            json={
                "item_id": "source:abc",
                "item_type": "source",
                "async_processing": async_processing,
            },
        )

    assert response.status_code == 200
    assert response.json()["message"] == "Source embedding job submitted"
    assert response.json()["command_id"] == "command:1"
    mock_submit.assert_called_once_with(
        "open_notebook", "embed_source", {"source_id": "source:abc"}
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "item_type, item",
    [
        ("source", Note(id="note:abc", content="text")),
        ("note", Source(id="source:abc", full_text="text")),
    ],
)
async def test_embed_rejects_mismatched_item_type(item_type, item):
    with (
        patch(
            "api.routers.embedding.model_manager.get_embedding_model",
            new=AsyncMock(return_value=object()),
        ),
        patch(f"api.routers.embedding.{item_type.capitalize()}.get", return_value=item),
        patch("open_notebook.domain.notebook.submit_command") as submit,
        pytest.raises(InvalidInputError, match="Item ID does not match item type"),
    ):
        await embed_content(EmbedRequest(item_id=item.id, item_type=item_type))

    submit.assert_not_called()


@pytest.mark.parametrize("command_id", [None, ""])
@pytest.mark.parametrize(
    "item_type, item",
    [
        ("source", Source(id="source:abc", full_text="text")),
        ("note", Note(id="note:abc", content="text")),
    ],
)
def test_embed_rejects_falsy_command_id(client, item_type, item, command_id):
    with (
        patch(
            "api.routers.embedding.model_manager.get_embedding_model",
            new=AsyncMock(return_value=object()),
        ),
        patch(f"api.routers.embedding.{item_type.capitalize()}.get", return_value=item),
        patch("open_notebook.domain.notebook.submit_command", return_value=command_id),
    ):
        response = client.post(
            "/api/embed", json={"item_id": item.id, "item_type": item_type}
        )

    assert response.status_code == 500
    assert response.json()["detail"] == f"Failed to submit {item_type} embedding job"
