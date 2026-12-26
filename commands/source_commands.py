import time
from collections import Counter
from typing import Any, Dict, List, Optional

from langchain_core.runnables import RunnableConfig
from loguru import logger
from surreal_commands import CommandInput, CommandOutput, command

from open_notebook.database.repository import ensure_record_id, repo_query
from open_notebook.domain.notebook import (
    PLACEHOLDER_SOURCE_TITLE,
    Source,
    fallback_source_title,
)
from open_notebook.domain.transformation import Transformation
from open_notebook.exceptions import (
    ConfigurationError,
    ContextLengthExceededError,
    IncompleteGenerationError,
    InvalidInputError,
    NotFoundError,
    QuotaExceededError,
)

try:
    from open_notebook.graphs.source import source_graph
    from open_notebook.graphs.transformation import graph as transform_graph
except ImportError as e:
    logger.error(f"Failed to import graphs: {e}")
    raise ValueError("graphs not available")


class SourceProcessingInput(CommandInput):
    source_id: str
    content_state: Dict[str, Any]
    notebook_ids: List[str]
    transformations: List[str]
    embed: bool


class SourceProcessingOutput(CommandOutput):
    success: bool
    source_id: str
    embedded_chunks: int = 0
    insights_created: int = 0
    processing_time: float
    error_message: Optional[str] = None


async def _replace_placeholder_title(input_data: SourceProcessingInput) -> None:
    """Give a source that failed processing a title other than "Processing...".

    The placeholder is only replaced on success, so a failed source kept it
    forever. Use the URL or file name instead, or clear the title so the UI
    shows "Untitled source". Best effort: never masks the original failure.
    """
    try:
        content_state = input_data.content_state or {}
        title = fallback_source_title(
            content_state.get("url"), content_state.get("file_path")
        )
        # One conditional UPDATE instead of load-and-save: it cannot overwrite
        # a title the user set meanwhile, and `title = NONE` clears the field
        # (save() skips None values).
        await repo_query(
            "UPDATE $id SET title = "
            + ("$title" if title else "NONE")
            + " WHERE title = $placeholder",
            {
                "id": ensure_record_id(input_data.source_id),
                "title": title,
                "placeholder": PLACEHOLDER_SOURCE_TITLE,
            },
        )
    except Exception as e:
        logger.debug(
            f"Could not replace placeholder title of source {input_data.source_id}: {e}"
        )


@command(
    "process_source",
    app="open_notebook",
    retry={
        "max_attempts": 15,  # Handle deep queues (workaround for SurrealDB v2 transaction conflicts)
        "wait_strategy": "exponential_jitter",
        "wait_min": 1,
        "wait_max": 120,  # Allow queue to drain
        "stop_on": [
            ValueError,
            ConfigurationError,
            ContextLengthExceededError,
            IncompleteGenerationError,
            NotFoundError,
            QuotaExceededError,
        ],  # Don't retry validation/config errors, incomplete generations, or a
        # record deleted mid-processing (NotFoundError means "missing", never a
        # DB failure: ObjectModel.get raises DatabaseOperationError for those)
        "retry_log_level": "debug",  # Avoid log noise during transaction conflicts
    },
)
async def process_source_command(
    input_data: SourceProcessingInput,
) -> SourceProcessingOutput:
    """
    Process source content using the source_graph workflow
    """
    start_time = time.time()

    try:
        logger.info(f"Starting source processing for source: {input_data.source_id}")
        logger.info(f"Notebook IDs: {input_data.notebook_ids}")
        logger.info(f"Transformations: {input_data.transformations}")
        logger.info(f"Embed: {input_data.embed}")

        # 1. Load transformation objects from IDs
        transformations = []
        for trans_id in input_data.transformations:
            logger.info(f"Loading transformation: {trans_id}")
            try:
                transformation = await Transformation.get(trans_id)
            except NotFoundError as e:
                # Same as a deleted source below: permanent, not transient.
                raise ValueError(f"Transformation '{trans_id}' no longer exists") from e
            if not transformation:
                raise ValueError(f"Transformation '{trans_id}' not found")
            transformations.append(transformation)

        logger.info(f"Loaded {len(transformations)} transformations")

        # 2. Get existing source record to update its command field
        try:
            source = await Source.get(input_data.source_id)
        except NotFoundError as e:
            # The source was removed after this job was queued (e.g. a sync tool
            # deleted it, or the record was cleaned up). The job can never
            # succeed: raise a permanent error (ValueError is in `stop_on`) so
            # surreal-commands marks it failed instead of spending 15 retries
            # with exponential backoff, which starves every job behind it.
            raise ValueError(
                f"Source '{input_data.source_id}' no longer exists "
                "(deleted before processing?)"
            ) from e
        if not source:
            raise ValueError(f"Source '{input_data.source_id}' not found")

        # Update source with command reference
        source.command = (
            ensure_record_id(input_data.execution_context.command_id)
            if input_data.execution_context
            else None
        )
        await source.save()

        logger.info(f"Updated source {source.id} with command reference")

        # 3. Process source with all notebooks
        logger.info(f"Processing source with {len(input_data.notebook_ids)} notebooks")

        # Skip transformations that already produced an insight on this source
        # so a process_source retry only runs the remaining ones (#1665).
        # Titles are not unique, so the saved insights are counted per title
        # and only that many transformations are skipped: two that share a
        # title must both run. The check reads a snapshot, and add_insight
        # only queues create_insight, so a fast retry can still miss an
        # insight that has not been written yet (the in-flight case is #891).
        if transformations:
            saved = Counter(
                insight.insight_type for insight in await source.get_insights()
            )
            remaining = []
            skipped = []
            for transformation in transformations:
                if saved[transformation.title] > 0:
                    saved[transformation.title] -= 1
                    skipped.append(transformation.title)
                else:
                    remaining.append(transformation)
            if skipped:
                logger.info(
                    f"Skipping transformations already saved for source "
                    f"{source.id}: {skipped}"
                )
            transformations = remaining

        # Execute source_graph with all notebooks.
        # LangGraph accepts a partial state dict at runtime, but its typed
        # overloads require the full state type (langgraph typing limitation).
        result = await source_graph.ainvoke(  # type: ignore[call-overload]
            {
                "content_state": input_data.content_state,
                "notebook_ids": input_data.notebook_ids,  # Use notebook_ids (plural) as expected by SourceState
                "apply_transformations": transformations,
                "embed": input_data.embed,
                "source_id": input_data.source_id,  # Add the source_id to the state
            }
        )

        processed_source = result["source"]

        # 4. Gather processing results (notebook associations handled by source_graph)
        # Note: embedding is fire-and-forget (async job), so we can't query the
        # count here — it hasn't completed yet. The embed_source_command logs
        # the actual count when it finishes.
        insights_list = await processed_source.get_insights()
        insights_created = len(insights_list)

        processing_time = time.time() - start_time
        embed_status = "submitted" if input_data.embed else "skipped"
        logger.info(
            f"Successfully processed source: {processed_source.id} in {processing_time:.2f}s"
        )
        logger.info(f"Created {insights_created} insights, embedding {embed_status}")

        return SourceProcessingOutput(
            success=True,
            source_id=str(processed_source.id),
            embedded_chunks=0,
            insights_created=insights_created,
            processing_time=processing_time,
        )

    except IncompleteGenerationError as e:
        logger.error(
            f"Generation failed (permanent) for source {input_data.source_id}: {e}"
        )
        await _replace_placeholder_title(input_data)
        raise  # Preserve failed job status; stop_on prevents automatic retries.
    except QuotaExceededError as e:
        # The provider has no credit or quota left: permanent until the user
        # adds credit, and stop_on prevents automatic retries.
        logger.error(
            f"Source processing failed (permanent), provider quota exhausted "
            f"for source {input_data.source_id}: {e}"
        )
        await _replace_placeholder_title(input_data)
        raise
    except NotFoundError as e:
        # E.g. the source was deleted while extraction ran (save_source re-reads
        # it). Permanent: stop_on prevents retries that would starve the queue.
        logger.error(
            f"Source processing failed (permanent), record no longer exists: {e}"
        )
        raise
    except ValueError as e:
        # Validation errors are permanent failures. Re-raise so surreal-commands
        # marks the job as `failed` (stop_on=[ValueError] already prevents
        # pointless retries). Returning a success=False result instead marks the
        # job `completed` (is_success() checks job status, not the payload),
        # which hid extraction failures and left the source without a retryable
        # `failed` status in the UI.
        logger.error(f"Source processing failed (permanent): {e}")
        await _replace_placeholder_title(input_data)
        raise
    except Exception as e:
        # Transient failure - will be retried (surreal-commands logs final failure)
        logger.debug(f"Transient error processing source {input_data.source_id}: {e}")
        # The command cannot tell its last attempt from an earlier one, so the
        # fallback is written on every failure; a later successful attempt
        # still replaces it with the extracted title (see save_source).
        await _replace_placeholder_title(input_data)
        raise


# =============================================================================
# RUN TRANSFORMATION COMMAND
# =============================================================================


class RunTransformationInput(CommandInput):
    """Input for running a transformation on an existing source."""

    source_id: str
    transformation_id: str


class RunTransformationOutput(CommandOutput):
    """Output from transformation command."""

    success: bool
    source_id: str
    transformation_id: str
    processing_time: float
    error_message: Optional[str] = None


@command(
    "run_transformation",
    app="open_notebook",
    retry={
        "max_attempts": 5,
        "wait_strategy": "exponential_jitter",
        "wait_min": 1,
        "wait_max": 60,
        "stop_on": [
            ValueError,
            ConfigurationError,
            ContextLengthExceededError,
            IncompleteGenerationError,
            InvalidInputError,
            NotFoundError,
            QuotaExceededError,
        ],  # Don't retry validation/config errors, incomplete generations, or
        # a source/transformation deleted before the job ran
        "retry_log_level": "warning",
    },
)
async def run_transformation_command(
    input_data: RunTransformationInput,
) -> RunTransformationOutput:
    """
    Run a transformation on an existing source to generate an insight.

    This command runs the transformation graph which:
    1. Loads the source and transformation
    2. Calls the LLM to generate insight content
    3. Creates the insight via create_insight command (fire-and-forget)

    Use this command for UI-triggered insight generation to avoid blocking
    the HTTP request while the LLM processes.

    Retry Strategy:
    - Retries up to 5 times for transient failures (network, timeout, etc.)
    - Uses exponential-jitter backoff (1-60s)
    - Does NOT retry permanent failures (ValueError for validation errors)
    """
    start_time = time.time()

    try:
        logger.info(
            f"Running transformation {input_data.transformation_id} "
            f"on source {input_data.source_id}"
        )

        # Load source
        source = await Source.get(input_data.source_id)
        if not source:
            raise ValueError(f"Source '{input_data.source_id}' not found")

        # Load transformation
        transformation = await Transformation.get(input_data.transformation_id)
        if not transformation:
            raise ValueError(
                f"Transformation '{input_data.transformation_id}' not found"
            )

        # Run transformation graph (includes LLM call + insight creation).
        # LangGraph accepts a partial state dict at runtime, but its typed
        # overloads require the full state type (langgraph typing limitation).
        await transform_graph.ainvoke(  # type: ignore[call-overload]
            input=dict(source=source, transformation=transformation),
            config=RunnableConfig(configurable={"model_id": transformation.model_id}),
        )

        processing_time = time.time() - start_time
        logger.info(
            f"Successfully ran transformation {input_data.transformation_id} "
            f"on source {input_data.source_id} in {processing_time:.2f}s"
        )

        return RunTransformationOutput(
            success=True,
            source_id=input_data.source_id,
            transformation_id=input_data.transformation_id,
            processing_time=processing_time,
        )

    except QuotaExceededError as e:
        # The provider has no credit or quota left: permanent until the user
        # adds credit, and stop_on prevents automatic retries.
        logger.error(
            f"Transformation {input_data.transformation_id} failed (permanent) "
            f"on source {input_data.source_id}, provider quota exhausted: {e}"
        )
        raise
    except (IncompleteGenerationError, InvalidInputError, NotFoundError) as e:
        # e.g. the source has no text to transform
        logger.error(
            f"Generation failed (permanent) for transformation "
            f"{input_data.transformation_id} on source {input_data.source_id}: {e}"
        )
        raise  # Preserve failed job status; stop_on prevents automatic retries.
    except ValueError as e:
        # Validation errors are permanent failures - don't retry
        processing_time = time.time() - start_time
        logger.error(
            f"Failed to run transformation {input_data.transformation_id} "
            f"on source {input_data.source_id}: {e}"
        )
        return RunTransformationOutput(
            success=False,
            source_id=input_data.source_id,
            transformation_id=input_data.transformation_id,
            processing_time=processing_time,
            error_message=str(e),
        )
    except Exception as e:
        # Transient failure - will be retried (surreal-commands logs final failure)
        logger.debug(
            f"Transient error running transformation {input_data.transformation_id} "
            f"on source {input_data.source_id}: {e}"
        )
        raise
