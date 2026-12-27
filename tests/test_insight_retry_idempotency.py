"""Regression tests for retry-induced duplicate insight creation (#1665).

Two background retry paths could create duplicate source_insight rows:
1. create_insight_command ran CREATE source_insight and then called
   submit_command("open_notebook", "embed_insight", ...) without isolating
   submission errors, causing transient queue failures to retry CREATE.
2. process_source_command retried up to 15 times with the full transformations
   list even for transformations that had already persisted an insight.
"""

from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from open_notebook.domain.notebook import Source, SourceInsight
from open_notebook.domain.transformation import Transformation
from open_notebook.exceptions import DatabaseOperationError


def _make_transformation(trans_id: str, name: str, title: str) -> Transformation:
    return Transformation(
        id=trans_id,
        name=name,
        title=title,
        description=f"{title} description",
        prompt=f"Generate {title}",
        apply_default=True,
    )


def _make_mock_source(
    source_id: str = "source:s1",
    insights: list[SourceInsight] | None = None,
) -> MagicMock:
    source = MagicMock(spec=Source)
    source.id = source_id
    source.command = None
    source.save = AsyncMock()
    source.get_insights = AsyncMock(return_value=insights or [])
    return source


class TestCreateInsightEmbedIsolation:
    """#1665 Path 1: embed_insight submission failure must not retry CREATE."""

    @pytest.mark.asyncio
    @pytest.mark.parametrize(
        "submit_error",
        [
            RuntimeError("SurrealDB transaction conflict"),
            ValueError("bad queue payload"),
        ],
    )
    async def test_create_insight_returns_success_when_embed_submission_fails(
        self, submit_error: Exception
    ):
        """After CREATE source_insight succeeds, a failed embed_insight submit
        must log and return success=True so surreal-commands does not retry
        CREATE and insert a duplicate insight (#1665).
        """
        from commands.embedding_commands import (
            CreateInsightInput,
            create_insight_command,
        )

        with (
            patch(
                "commands.embedding_commands.repo_query",
                new=AsyncMock(return_value=[{"id": "source_insight:ins1"}]),
            ) as mock_repo_query,
            patch(
                "commands.embedding_commands.submit_command",
                side_effect=submit_error,
            ),
        ):
            result = await create_insight_command(
                CreateInsightInput(
                    source_id="source:s1",
                    insight_type="Summary",
                    content="Generated summary",
                )
            )

        assert result.success is True
        assert result.insight_id == "source_insight:ins1"
        assert result.error_message is None
        mock_repo_query.assert_awaited_once()

    @pytest.mark.asyncio
    async def test_create_insight_retries_when_db_create_fails_transiently(self):
        """Transient DB failures during CREATE source_insight must still
        propagate so surreal-commands retries the creation (#1665).
        """
        from commands.embedding_commands import (
            CreateInsightInput,
            create_insight_command,
        )

        with (
            patch(
                "commands.embedding_commands.repo_query",
                new=AsyncMock(side_effect=RuntimeError("can be retried")),
            ),
            patch("commands.embedding_commands.submit_command") as mock_submit,
        ):
            with pytest.raises(RuntimeError, match="can be retried"):
                await create_insight_command(
                    CreateInsightInput(
                        source_id="source:s1",
                        insight_type="Summary",
                        content="Generated summary",
                    )
                )

        mock_submit.assert_not_called()


class TestProcessSourceRetryTransformationSkip:
    """#1665 Path 2: process_source retries must skip saved transformations."""

    @pytest.mark.asyncio
    async def test_process_source_retry_skips_existing_insights(self):
        """On retry, transformations whose insight_type already exists on the
        source are filtered out before invoking source_graph (#1665).
        """
        from commands.source_commands import (
            SourceProcessingInput,
            process_source_command,
        )

        t1 = _make_transformation("transformation:1", "summary", "Summary")
        t2 = _make_transformation("transformation:2", "key_points", "Key Points")
        existing = [
            SourceInsight(
                id="source_insight:ins1",
                insight_type="Summary",
                content="Already persisted summary",
            )
        ]
        all_after = existing + [
            SourceInsight(
                id="source_insight:ins2",
                insight_type="Key Points",
                content="Newly created key points",
            )
        ]
        source = _make_mock_source(insights=existing)
        processed_source = _make_mock_source(insights=all_after)

        with (
            patch(
                "commands.source_commands.Transformation.get",
                new=AsyncMock(side_effect=[t1, t2]),
            ),
            patch(
                "commands.source_commands.Source.get",
                new=AsyncMock(return_value=source),
            ),
            patch(
                "commands.source_commands.source_graph.ainvoke",
                new=AsyncMock(return_value={"source": processed_source}),
            ) as mock_ainvoke,
        ):
            result = await process_source_command(
                SourceProcessingInput(
                    source_id="source:s1",
                    content_state={"content": "hello"},
                    notebook_ids=[],
                    transformations=["transformation:1", "transformation:2"],
                    embed=False,
                )
            )

        assert result.success is True
        assert result.insights_created == 2
        assert mock_ainvoke.await_args is not None
        graph_input = mock_ainvoke.await_args.args[0]
        assert graph_input["apply_transformations"] == [t2]

    @pytest.mark.asyncio
    async def test_process_source_retry_skips_all_when_all_insights_exist(self):
        """If all transformations already saved insights before a transient
        post-graph failure, retry invokes source_graph with empty list (#1665).
        """
        from commands.source_commands import (
            SourceProcessingInput,
            process_source_command,
        )

        t1 = _make_transformation("transformation:1", "summary", "Summary")
        t2 = _make_transformation("transformation:2", "key_points", "Key Points")
        existing = [
            SourceInsight(
                id="source_insight:ins1",
                insight_type="Summary",
                content="Summary text",
            ),
            SourceInsight(
                id="source_insight:ins2",
                insight_type="Key Points",
                content="Key points text",
            ),
        ]
        source = _make_mock_source(insights=existing)
        processed_source = _make_mock_source(insights=existing)

        with (
            patch(
                "commands.source_commands.Transformation.get",
                new=AsyncMock(side_effect=[t1, t2]),
            ),
            patch(
                "commands.source_commands.Source.get",
                new=AsyncMock(return_value=source),
            ),
            patch(
                "commands.source_commands.source_graph.ainvoke",
                new=AsyncMock(return_value={"source": processed_source}),
            ) as mock_ainvoke,
        ):
            result = await process_source_command(
                SourceProcessingInput(
                    source_id="source:s1",
                    content_state={"content": "hello"},
                    notebook_ids=[],
                    transformations=["transformation:1", "transformation:2"],
                    embed=False,
                )
            )

        assert result.success is True
        assert result.insights_created == 2
        assert mock_ainvoke.await_args is not None
        graph_input = mock_ainvoke.await_args.args[0]
        assert graph_input["apply_transformations"] == []

    @pytest.mark.asyncio
    async def test_process_source_retry_runs_second_transformation_with_same_title(
        self,
    ):
        """Titles are not unique: when two transformations share a title and
        only one insight was saved, the retry skips one and runs the other.
        """
        from commands.source_commands import (
            SourceProcessingInput,
            process_source_command,
        )

        t1 = _make_transformation("transformation:1", "summary_short", "Summary")
        t2 = _make_transformation("transformation:2", "summary_long", "Summary")
        t3 = _make_transformation("transformation:3", "key_points", "Key Points")
        existing = [
            SourceInsight(
                id="source_insight:ins1",
                insight_type="Summary",
                content="The only summary saved before the failure",
            )
        ]
        source = _make_mock_source(insights=existing)
        processed_source = _make_mock_source(insights=existing)

        with (
            patch(
                "commands.source_commands.Transformation.get",
                new=AsyncMock(side_effect=[t1, t2, t3]),
            ),
            patch(
                "commands.source_commands.Source.get",
                new=AsyncMock(return_value=source),
            ),
            patch(
                "commands.source_commands.source_graph.ainvoke",
                new=AsyncMock(return_value={"source": processed_source}),
            ) as mock_ainvoke,
        ):
            result = await process_source_command(
                SourceProcessingInput(
                    source_id="source:s1",
                    content_state={"content": "hello"},
                    notebook_ids=[],
                    transformations=[
                        "transformation:1",
                        "transformation:2",
                        "transformation:3",
                    ],
                    embed=False,
                )
            )

        assert result.success is True
        assert mock_ainvoke.await_args is not None
        graph_input = mock_ainvoke.await_args.args[0]
        assert graph_input["apply_transformations"] == [t2, t3]

    @pytest.mark.asyncio
    async def test_process_source_initial_run_runs_all_transformations(self):
        """When no insights exist yet, all requested transformations run (#1665)."""
        from commands.source_commands import (
            SourceProcessingInput,
            process_source_command,
        )

        t1 = _make_transformation("transformation:1", "summary", "Summary")
        t2 = _make_transformation("transformation:2", "key_points", "Key Points")
        source = _make_mock_source(insights=[])
        processed_source = _make_mock_source(
            insights=[
                SourceInsight(
                    id="source_insight:ins1",
                    insight_type="Summary",
                    content="Summary text",
                ),
                SourceInsight(
                    id="source_insight:ins2",
                    insight_type="Key Points",
                    content="Key points text",
                ),
            ]
        )

        with (
            patch(
                "commands.source_commands.Transformation.get",
                new=AsyncMock(side_effect=[t1, t2]),
            ),
            patch(
                "commands.source_commands.Source.get",
                new=AsyncMock(return_value=source),
            ),
            patch(
                "commands.source_commands.source_graph.ainvoke",
                new=AsyncMock(return_value={"source": processed_source}),
            ) as mock_ainvoke,
        ):
            result = await process_source_command(
                SourceProcessingInput(
                    source_id="source:s1",
                    content_state={"content": "hello"},
                    notebook_ids=[],
                    transformations=["transformation:1", "transformation:2"],
                    embed=False,
                )
            )

        assert result.success is True
        assert result.insights_created == 2
        assert mock_ainvoke.await_args is not None
        graph_input = mock_ainvoke.await_args.args[0]
        assert graph_input["apply_transformations"] == [t1, t2]

    @pytest.mark.asyncio
    async def test_process_source_transient_get_insights_error_stays_retryable(self):
        """Transient DB error from source.get_insights() must propagate so
        process_source retries instead of silently skipping checks (#1665).
        """
        from commands.source_commands import (
            SourceProcessingInput,
            process_source_command,
        )

        t1 = _make_transformation("transformation:1", "summary", "Summary")
        source = _make_mock_source()
        source.get_insights = AsyncMock(
            side_effect=DatabaseOperationError("transient db blip")
        )

        with (
            patch(
                "commands.source_commands.Transformation.get",
                new=AsyncMock(return_value=t1),
            ),
            patch(
                "commands.source_commands.Source.get",
                new=AsyncMock(return_value=source),
            ),
            patch(
                "commands.source_commands._replace_placeholder_title",
                new=AsyncMock(),
            ),
            patch(
                "commands.source_commands.source_graph.ainvoke",
                new=AsyncMock(),
            ) as mock_ainvoke,
        ):
            with pytest.raises(DatabaseOperationError, match="transient db blip"):
                await process_source_command(
                    SourceProcessingInput(
                        source_id="source:s1",
                        content_state={"content": "hello"},
                        notebook_ids=[],
                        transformations=["transformation:1"],
                        embed=False,
                    )
                )

        mock_ainvoke.assert_not_awaited()


class TestIntentionalRerunPreserved:
    """#1665 + #891: Manual run_transformation must still allow creating new insights."""

    @pytest.mark.asyncio
    async def test_run_transformation_still_allows_intentional_rerun(self):
        """Explicitly running a transformation on a source that already has an
        insight of the same type must still invoke transform_graph (#1665).
        """
        from commands.source_commands import (
            RunTransformationInput,
            run_transformation_command,
        )

        t1 = _make_transformation("transformation:1", "summary", "Summary")
        existing = [
            SourceInsight(
                id="source_insight:ins1",
                insight_type="Summary",
                content="Previous summary",
            )
        ]
        source = _make_mock_source(insights=existing)

        with (
            patch(
                "commands.source_commands.Source.get",
                new=AsyncMock(return_value=source),
            ),
            patch(
                "commands.source_commands.Transformation.get",
                new=AsyncMock(return_value=t1),
            ),
            patch(
                "commands.source_commands.transform_graph.ainvoke",
                new=AsyncMock(return_value={"output": "Regenerated summary"}),
            ) as mock_ainvoke,
        ):
            result = await run_transformation_command(
                RunTransformationInput(
                    source_id="source:s1",
                    transformation_id="transformation:1",
                )
            )

        assert result.success is True
        mock_ainvoke.assert_awaited_once()
