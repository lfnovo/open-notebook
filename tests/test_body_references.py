"""Missing body/form references are invalid input (#1733)."""

import json
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi.testclient import TestClient

from open_notebook.exceptions import NotFoundError


@pytest.fixture
def client():
    from api.main import app

    return TestClient(app)


def assert_missing(response, detail="missing record"):
    assert response.status_code == 400
    assert response.json()["detail"] == detail


@pytest.mark.parametrize("model", ["Source", "Note"])
@pytest.mark.parametrize("async_processing", [False, True])
def test_embed_missing_item(client, model, async_processing):
    item_type = model.lower()
    with (
        patch(
            "api.routers.embedding.CommandService.submit_command_job",
            return_value="cmd",
        ) as submit,
        patch("api.routers.embedding.model_manager.get_embedding_model"),
        patch(
            f"api.routers.embedding.{model}.get",
            side_effect=NotFoundError("missing record"),
        ),
    ):
        response = client.post(
            "/api/embed",
            json={
                "item_id": f"{item_type}:gone",
                "item_type": item_type,
                "async_processing": async_processing,
            },
        )
    submit.assert_not_awaited()
    assert_missing(response, f"{item_type} not found")


@pytest.mark.parametrize(
    ("item_type", "item_id"),
    [("source", "note:1"), ("note", "source:1"), ("source", "1"), ("note", "1")],
)
@pytest.mark.parametrize("async_processing", [False, True])
def test_embed_invalid_prefix(client, item_type, item_id, async_processing):
    with (
        patch("api.routers.embedding.model_manager.get_embedding_model") as get_model,
        patch("api.routers.embedding.Source.get") as get_source,
        patch("api.routers.embedding.Note.get") as get_note,
        patch("api.routers.embedding.CommandService.submit_command_job") as submit,
    ):
        response = client.post(
            "/api/embed",
            json={
                "item_id": item_id,
                "item_type": item_type,
                "async_processing": async_processing,
            },
        )
    assert_missing(response, f"{item_type} not found")
    get_model.assert_not_called()
    get_source.assert_not_called()
    get_note.assert_not_called()
    submit.assert_not_called()


@pytest.mark.parametrize("route", ["sessions", "context"])
def test_chat_missing_notebook(client, route):
    data: dict[str, object] = {"notebook_id": "notebook:gone"}
    if route == "context":
        data["context_config"] = {}
    with patch(
        "api.routers.chat.Notebook.get", side_effect=NotFoundError("missing record")
    ):
        response = client.post(f"/api/chat/{route}", json=data)
    assert_missing(
        response, "Notebook not found" if route == "sessions" else "missing record"
    )


def test_execute_missing_session(client):
    with patch(
        "api.routers.chat.ChatSession.get", side_effect=NotFoundError("missing record")
    ):
        response = client.post(
            "/api/chat/execute",
            json={"session_id": "gone", "message": "hi", "context": {}},
        )
    assert_missing(response, "Session not found")


def test_create_note_missing_notebook(client):
    with (
        patch("api.routers.notes.Note.save") as save,
        patch(
            "open_notebook.domain.notebook.Notebook.get",
            side_effect=NotFoundError("missing record"),
        ),
    ):
        response = client.post(
            "/api/notes", json={"notebook_id": "notebook:gone", "content": "hi"}
        )
    save.assert_not_awaited()
    assert_missing(response, "Notebook not found")


def test_create_note_notebook_disappears_before_link(client):
    with (
        patch("api.routers.notes.Note.save") as save,
        patch(
            "open_notebook.domain.notebook.Notebook.get",
            side_effect=[MagicMock(), NotFoundError("missing record")],
        ),
    ):
        response = client.post(
            "/api/notes", json={"notebook_id": "notebook:gone", "content": "hi"}
        )
    save.assert_awaited_once()
    assert_missing(response, "Notebook not found")


def test_create_session_falsey_notebook(client):
    with (
        patch("api.routers.chat.Notebook.get", return_value=None),
        patch("api.routers.chat.ChatSession.save") as save,
        patch("api.routers.chat.ChatSession.relate_to_notebook"),
    ):
        response = client.post(
            "/api/chat/sessions", json={"notebook_id": "notebook:gone"}
        )
    save.assert_not_awaited()
    assert_missing(response, "Notebook not found")


@pytest.mark.parametrize("route", ["/sources", "/sources/json"])
@pytest.mark.parametrize(
    "field,model", [("notebooks", "Notebook"), ("transformations", "Transformation")]
)
def test_source_missing_reference(client, route, field, model):
    ids = [f"{model.lower()}:gone"]
    data = {"type": "text", "content": "hello"}
    with patch(
        f"api.routers.sources.{model}.get", side_effect=NotFoundError("missing record")
    ):
        if route == "/sources":
            response = client.post(
                "/api/sources", data={**data, field: json.dumps(ids)}
            )
        else:
            response = client.post("/api/sources/json", json={**data, field: ids})
    assert_missing(response)


@pytest.mark.parametrize("missing_path", [False, True])
def test_insight_missing_reference(client, missing_path):
    with (
        patch(
            "api.routers.sources.Source.get", return_value=MagicMock(full_text="text")
        ) as source,
        patch(
            "api.routers.sources.Transformation.get",
            side_effect=NotFoundError("missing record"),
        ),
    ):
        if missing_path:
            source.side_effect = NotFoundError("missing source")
        response = client.post(
            "/api/sources/source:1/insights",
            json={"transformation_id": "transformation:gone"},
        )
    if missing_path:
        assert response.status_code == 404
    else:
        assert_missing(response)


@pytest.mark.parametrize("missing_path", [False, True])
def test_save_insight_as_note_missing_reference(client, missing_path):
    insight = MagicMock()
    insight.save_as_note = AsyncMock()
    with (
        patch("api.routers.insights.SourceInsight.get", return_value=insight) as get,
        patch(
            "api.routers.insights.Notebook.get",
            side_effect=NotFoundError("missing record"),
        ),
    ):
        if missing_path:
            get.side_effect = NotFoundError("missing insight")
        response = client.post(
            "/api/insights/source_insight:1/save-as-note",
            json={"notebook_id": "notebook:gone"},
        )
    insight.save_as_note.assert_not_awaited()
    if missing_path:
        assert response.status_code == 404
        assert response.json()["detail"] == "Insight not found"
    else:
        assert_missing(response, "Notebook not found")


@pytest.mark.parametrize("route", ["/api/search/ask", "/api/search/ask/simple"])
@pytest.mark.parametrize(
    "field, label",
    [
        ("strategy_model", "Strategy model"),
        ("answer_model", "Answer model"),
        ("final_answer_model", "Final answer model"),
    ],
)
def test_ask_missing_model(client, route, field, label):
    async def get(model_id):
        if model_id == "model:gone":
            raise NotFoundError("missing record")
        return MagicMock()

    body = {
        "question": "q",
        "strategy_model": "model:s",
        "answer_model": "model:a",
        "final_answer_model": "model:f",
        field: "model:gone",
    }
    with (
        patch("api.routers.search.Model.get", side_effect=get),
        patch("api.routers.search.model_manager.get_embedding_model") as embedding,
    ):
        response = client.post(route, json=body)
    embedding.assert_not_awaited()
    assert_missing(response, f"{label} model:gone not found")


def test_create_transformation_missing_model(client):
    with patch(
        "api.routers.transformations.Model.get",
        side_effect=NotFoundError("missing record"),
    ):
        response = client.post(
            "/api/transformations",
            json={
                "name": "test",
                "title": "Test",
                "description": "test",
                "prompt": "test",
                "model_id": "model:gone",
            },
        )
    assert_missing(response)


def test_update_transformation_missing_model(client):
    with (
        patch("api.routers.transformations.Transformation.get"),
        patch(
            "api.routers.transformations.Model.get",
            side_effect=NotFoundError("missing record"),
        ),
    ):
        response = client.put(
            "/api/transformations/transformation:1", json={"model_id": "model:gone"}
        )
    assert_missing(response)


@pytest.mark.parametrize(
    "missing", ["transformation", "explicit_model", "stored_model"]
)
def test_execute_transformation_missing_reference(client, missing):
    data = {"transformation_id": "transformation:1", "input_text": "hello"}
    if missing == "explicit_model":
        data["model_id"] = "model:gone"
    with (
        patch(
            "api.routers.transformations.Transformation.get",
            return_value=MagicMock(model_id="model:gone"),
        ) as transformation,
        patch(
            "api.routers.transformations.Model.get",
            side_effect=NotFoundError("missing record"),
        ),
    ):
        if missing == "transformation":
            transformation.side_effect = NotFoundError("missing record")
        response = client.post("/api/transformations/execute", json=data)
    if missing == "stored_model":
        assert response.status_code == 404
    else:
        assert_missing(response)


def test_execute_transformation_missing_stored_model_detail(client):
    with (
        patch(
            "api.routers.transformations.Transformation.get",
            return_value=MagicMock(model_id="model:gone"),
        ),
        patch("api.routers.transformations.Model.get", return_value=None),
    ):
        response = client.post(
            "/api/transformations/execute",
            json={"transformation_id": "transformation:1", "input_text": "hello"},
        )
    assert response.status_code == 404
    assert response.json() == {"detail": "Model not found"}
