"""A source chat turn queued behind an orphaned turn sends keepalives while it waits (#1327)."""

import asyncio
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest

from api.routers import source_chat
from api.routers._chat_shared import release_session_lock, session_lock


@pytest.mark.asyncio
async def test_waiting_for_session_lock_emits_keepalive_frames():
    session_id = "test-source-chat-lock-keepalive"
    held = session_lock(session_id)
    await held.acquire()
    try:
        frames = []

        async def collect():
            gen = source_chat.stream_source_chat_response(
                session_id, "source:1", "question"
            )
            async for frame in gen:
                frames.append(frame)
                if len(frames) >= 2:
                    await gen.aclose()
                    return

        with patch.object(source_chat, "KEEPALIVE_INTERVAL_SECONDS", 0.01):
            await asyncio.wait_for(collect(), timeout=5)
    finally:
        held.release()
        release_session_lock(session_id)

    assert frames
    assert all(frame.startswith(":") for frame in frames), frames
    assert not any("user_message" in frame for frame in frames)


@pytest.mark.asyncio
async def test_second_turn_waits_for_the_first_on_the_same_session():
    session_id = "test-source-chat-second-turn"
    graph = MagicMock()
    graph.get_state.return_value = SimpleNamespace(values={"messages": []})
    graph.invoke.return_value = {"messages": []}
    # Stands in for the orphaned first turn, which holds the session lock.
    held = session_lock(session_id)
    await held.acquire()
    try:
        with (
            patch.object(source_chat, "source_chat_graph", graph),
            patch.object(source_chat, "KEEPALIVE_INTERVAL_SECONDS", 0.01),
        ):
            frames = []

            async def collect():
                async for frame in source_chat.stream_source_chat_response(
                    session_id, "source:1", "second question"
                ):
                    frames.append(frame)

            task = asyncio.ensure_future(collect())
            await asyncio.sleep(0.1)

            # While the first turn holds the lock, the second is not started.
            assert not task.done()
            assert not any("user_message" in frame for frame in frames), frames
            assert graph.invoke.call_count == 0
            assert frames and all(frame.startswith(":") for frame in frames)

            held.release()
            release_session_lock(session_id)
            await asyncio.wait_for(task, timeout=5)
    finally:
        if held.locked():
            held.release()
        release_session_lock(session_id)

    assert graph.invoke.call_count == 1
    assert any("user_message" in frame for frame in frames), frames
    assert any('"type": "complete"' in frame for frame in frames), frames
