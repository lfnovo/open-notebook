"""Quota exhaustion is permanent; a plain 429 rate limit is still retried."""

import pytest
from surreal_commands import registry
from surreal_commands.core.retry import build_async_retry_instance

import commands  # noqa: F401  -- import registers the @command decorators
from open_notebook.exceptions import QuotaExceededError, RateLimitError
from open_notebook.utils.error_classifier import classify_error

QUOTA_MESSAGE = (
    "Error code: 429 - {'error': {'message': 'You exceeded your current quota, "
    "please check your plan and billing details.', 'type': 'insufficient_quota'}}"
)

RETRY_COMMANDS = [
    "open_notebook.process_source",
    "open_notebook.run_transformation",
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
