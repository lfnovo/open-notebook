"""Quota exhaustion is permanent; a plain 429 rate limit is still retried."""

from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from surreal_commands import registry
from surreal_commands.core.retry import build_async_retry_instance

import commands  # noqa: F401  -- import registers the @command decorators
from open_notebook.domain.notebook import PLACEHOLDER_SOURCE_TITLE, Source
from open_notebook.exceptions import QuotaExceededError, RateLimitError
from open_notebook.utils.embedding import EMBEDDING_MAX_RETRIES, generate_embeddings
from open_notebook.utils.error_classifier import classify_error

QUOTA_MESSAGE = (
    "Error code: 429 - {'error': {'message': 'You exceeded your current quota, "
    "please check your plan and billing details.', 'type': 'insufficient_quota'}}"
)

# Gemini's per-minute rate limit uses the same "exceeded your current quota"
# wording as OpenAI's exhausted-credit error, but it clears in seconds.
GEMINI_PER_MINUTE_MESSAGE = (
    "429 RESOURCE_EXHAUSTED. {'error': {'code': 429, 'message': 'You exceeded "
    "your current quota, please check your plan and billing details. For more "
    "information on this error, head to: "
    "https://ai.google.dev/gemini-api/docs/rate-limits.\\n* Quota exceeded for "
    "metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, "
    "limit: 10, model: gemini-2.0-flash\\nPlease retry in 41.6s.', "
    "'status': 'RESOURCE_EXHAUSTED'}}"
)

RETRY_COMMANDS = [
    "open_notebook.process_source",
    "open_notebook.run_transformation",
    "open_notebook.embed_note",
    "open_notebook.embed_insight",
    "open_notebook.embed_source",
    "open_notebook.create_insight",
]


def _config(command_id: str):
    item = registry.get_command_by_id(command_id)
    assert item is not None and item.retry_config is not None
    return item.retry_config


async def _count_attempts(config, exc: Exception) -> int:
    attempts = 0
    instant = config.model_copy(
        update={"wait_strategy": "fixed", "wait_time": 0, "wait_min": 0, "wait_max": 0}
    )
    with pytest.raises(type(exc)):
        async for attempt in build_async_retry_instance(instant):
            with attempt:
                attempts += 1
                raise exc
    return attempts


def test_quota_error_is_classified_as_quota():
    exc_class, message = classify_error(Exception(QUOTA_MESSAGE))
    assert exc_class is QuotaExceededError
    assert "credit or quota" in message


def test_plain_429_is_still_rate_limit():
    exc_class, _ = classify_error(Exception("429 Too Many Requests"))
    assert exc_class is RateLimitError


def test_gemini_per_minute_limit_is_rate_limit_not_quota():
    exc_class, _ = classify_error(Exception(GEMINI_PER_MINUTE_MESSAGE))
    assert exc_class is RateLimitError


def test_anthropic_low_credit_is_quota():
    exc_class, _ = classify_error(
        Exception(
            "Error code: 400 - {'type': 'error', 'error': {'type': "
            "'invalid_request_error', 'message': 'Your credit balance is too low "
            "to access the Anthropic API.'}}"
        )
    )
    assert exc_class is QuotaExceededError


def test_billing_mention_alone_is_not_quota():
    exc_class, _ = classify_error(
        Exception("503 Service Unavailable: billing service temporarily down")
    )
    assert exc_class is not QuotaExceededError


@pytest.mark.asyncio
async def test_embedding_quota_error_is_raised_unwrapped_without_retries():
    mock_model = MagicMock()
    mock_model.model_name = "test-embedder"
    mock_model.aembed = AsyncMock(side_effect=Exception(QUOTA_MESSAGE))

    with patch(
        "open_notebook.ai.models.model_manager.get_embedding_model",
        new=AsyncMock(return_value=mock_model),
    ):
        with pytest.raises(QuotaExceededError):
            await generate_embeddings(["text"])

    assert mock_model.aembed.call_count == 1


@pytest.mark.asyncio
async def test_embedding_gemini_per_minute_limit_is_retried():
    mock_model = MagicMock()
    mock_model.model_name = "test-embedder"
    mock_model.aembed = AsyncMock(side_effect=Exception(GEMINI_PER_MINUTE_MESSAGE))

    with (
        patch(
            "open_notebook.ai.models.model_manager.get_embedding_model",
            new=AsyncMock(return_value=mock_model),
        ),
        patch("open_notebook.utils.embedding.asyncio.sleep", new=AsyncMock()),
    ):
        with pytest.raises(RuntimeError):
            await generate_embeddings(["text"])

    assert mock_model.aembed.call_count == EMBEDDING_MAX_RETRIES


@pytest.mark.parametrize("command_id", RETRY_COMMANDS)
class TestRetryBehaviour:
    @pytest.mark.asyncio
    async def test_quota_attempted_once(self, command_id):
        attempts = await _count_attempts(
            _config(command_id), QuotaExceededError("no credit")
        )
        assert attempts == 1

    @pytest.mark.asyncio
    async def test_rate_limit_still_retried(self, command_id):
        config = _config(command_id)
        attempts = await _count_attempts(config, RateLimitError("slow down"))
        assert attempts == config.max_attempts


@pytest.mark.asyncio
async def test_process_source_quota_error_is_permanent_and_clears_placeholder():
    from commands.source_commands import SourceProcessingInput, process_source_command

    error = QuotaExceededError("no credit")
    data = SourceProcessingInput(
        source_id="source:test",
        content_state={"url": "https://example.com/a"},
        notebook_ids=[],
        transformations=[],
        embed=False,
    )
    repo_query = AsyncMock(return_value=[])
    with (
        patch(
            "commands.source_commands.Source.get",
            new=AsyncMock(return_value=Source(id="source:test")),
        ),
        patch.object(Source, "save", new_callable=AsyncMock),
        patch(
            "commands.source_commands.source_graph.ainvoke",
            new=AsyncMock(side_effect=error),
        ),
        patch("commands.source_commands.repo_query", new=repo_query),
        patch("commands.source_commands.logger") as logger,
    ):
        with pytest.raises(QuotaExceededError) as caught:
            await process_source_command(data)

    assert caught.value is error
    message = logger.error.call_args.args[0]
    assert "permanent" in message and "quota" in message
    assert "source:test" in message
    logger.debug.assert_not_called()
    assert repo_query.await_args is not None
    _, params = repo_query.await_args.args
    assert params["title"] == "https://example.com/a"
    assert params["placeholder"] == PLACEHOLDER_SOURCE_TITLE


@pytest.mark.asyncio
async def test_run_transformation_quota_error_is_permanent():
    from commands.source_commands import (
        RunTransformationInput,
        run_transformation_command,
    )

    error = QuotaExceededError("no credit")
    data = RunTransformationInput(
        source_id="source:test",
        transformation_id="transformation:test",
    )
    with (
        patch(
            "commands.source_commands.Source.get",
            new=AsyncMock(return_value=Source(id="source:test")),
        ),
        patch(
            "commands.source_commands.Transformation.get",
            new=AsyncMock(return_value=SimpleNamespace(model_id=None)),
        ),
        patch(
            "commands.source_commands.transform_graph.ainvoke",
            new=AsyncMock(side_effect=error),
        ),
        patch("commands.source_commands.logger") as logger,
    ):
        with pytest.raises(QuotaExceededError) as caught:
            await run_transformation_command(data)

    assert caught.value is error
    message = logger.error.call_args.args[0]
    assert "permanent" in message and "quota" in message
    assert "transformation:test" in message and "source:test" in message
    logger.debug.assert_not_called()
