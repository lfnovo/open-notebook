"""Chat, source chat and Ask tell the model the current date (#1714)."""

from datetime import datetime
from typing import cast
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from langchain_core.messages import AIMessage, HumanMessage
from langchain_core.runnables import RunnableConfig

from open_notebook.graphs.ask import ThreadState, write_final_answer
from open_notebook.graphs.chat import ThreadState as ChatThreadState
from open_notebook.graphs.chat import build_chat_payload
from open_notebook.utils.date_utils import current_date_label

CURRENT_DATE = "2026-12-12 (Saturday)"
EMPTY_CONFIG = cast(RunnableConfig, {"configurable": {}})


class TestCurrentDateLabel:
    def test_iso_date_and_weekday(self):
        assert current_date_label(datetime(2026, 12, 12, 23, 59)) == CURRENT_DATE

    def test_weekday_follows_the_date(self):
        assert current_date_label(datetime(2026, 12, 14)) == "2026-12-14 (Monday)"


class TestChatPrompt:
    def test_chat_system_prompt_contains_the_date(self):
        state = cast(ChatThreadState, {"messages": [HumanMessage(content="hi")]})
        with patch(
            "open_notebook.graphs.chat.current_date_label", return_value=CURRENT_DATE
        ):
            payload = build_chat_payload(state)

        assert CURRENT_DATE in payload[0].content


class TestSourceChatPrompt:
    def test_source_chat_system_prompt_contains_the_date(self):
        from open_notebook.graphs.source_chat import call_model_with_source_context

        model = MagicMock()
        model.invoke = MagicMock(return_value=AIMessage(content="answer"))
        state = {"source_id": "source:1", "messages": [HumanMessage(content="hi")]}
        with (
            patch(
                "open_notebook.graphs.source_chat.build_source_context",
                new=AsyncMock(return_value={"sources": [], "insights": []}),
            ),
            patch(
                "open_notebook.graphs.source_chat.provision_langchain_model",
                new=AsyncMock(return_value=model),
            ),
            patch(
                "open_notebook.graphs.source_chat.current_date_label",
                return_value=CURRENT_DATE,
            ),
        ):
            call_model_with_source_context(state, EMPTY_CONFIG)  # type: ignore[arg-type]

        system_message = model.invoke.call_args.args[0][0]
        assert CURRENT_DATE in system_message.content


class TestAskPrompts:
    @pytest.mark.asyncio
    async def test_strategy_prompt_contains_the_date(self):
        from open_notebook.graphs.ask import call_model_with_messages

        model = MagicMock()
        model.ainvoke = AsyncMock(
            return_value=MagicMock(
                content='{"reasoning": "r", "searches": '
                '[{"term": "rag", "instructions": "extract"}]}'
            )
        )
        with (
            patch(
                "open_notebook.graphs.ask.provision_langchain_model",
                new=AsyncMock(return_value=model),
            ) as provision,
            patch(
                "open_notebook.graphs.ask.current_date_label",
                return_value=CURRENT_DATE,
            ),
        ):
            await call_model_with_messages(
                cast(ThreadState, {"question": "which tasks are late?"}), EMPTY_CONFIG
            )

        assert CURRENT_DATE in provision.call_args.args[0]

    @pytest.mark.asyncio
    async def test_final_answer_prompt_contains_the_date(self):
        model = MagicMock()
        model.ainvoke = AsyncMock(return_value=MagicMock(content="final"))
        state = cast(ThreadState, {"question": "q", "answers": ["a"]})
        with (
            patch(
                "open_notebook.graphs.ask.provision_langchain_model",
                new=AsyncMock(return_value=model),
            ) as provision,
            patch(
                "open_notebook.graphs.ask.current_date_label",
                return_value=CURRENT_DATE,
            ),
        ):
            await write_final_answer(state, EMPTY_CONFIG)

        assert CURRENT_DATE in provision.call_args.args[0]
