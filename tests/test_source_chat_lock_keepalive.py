"""A source chat turn queued behind an orphaned turn sends keepalives while it waits (#1327)."""

import asyncio
from unittest.mock import patch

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
