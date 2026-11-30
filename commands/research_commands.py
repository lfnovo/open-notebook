"""Deep research worker commands: web search → candidates, import → sources.

Both build on :class:`open_notebook.mcp_client.McpClient`, the single owner of
all MCP traffic toward the configured orchestrator. The search command fetches
every hit with bounded concurrency, persists one ``research_candidate`` row per
unique (normalized) URL and stamps ``already_imported`` from the existing
duplicate lookup. The import command turns candidates into ``Source`` records;
it deliberately never runs ``process_source`` — the text was already extracted
by the MCP (spec §4.5), so importing is a pure database operation plus an
optional, reuse-only vectorize submission.
"""

import asyncio
import uuid
from typing import List, Optional, Tuple

from loguru import logger
from surreal_commands import CommandInput, CommandOutput, command

from api.routers.sources import find_duplicate_sources, normalize_source_url
from open_notebook.config import MCP_ORCHESTRATOR_KEY, MCP_ORCHESTRATOR_URL
from open_notebook.domain.notebook import (
    Asset,
    Notebook,
    Source,
    fallback_source_title,
)
from open_notebook.domain.research import ResearchCandidate, domain_of
from open_notebook.exceptions import (
    ConfigurationError,
    ExternalServiceError,
    NotFoundError,
)
from open_notebook.mcp_client import (
    CandidateDraft,
    FetchedText,
    McpClient,
    McpToolError,
)
from open_notebook.utils.url_validation import validate_url

#: Cap on the scrape fan-out so one search cannot hammer the orchestrator
#: (spec §7 bounds; each page is also capped by MAX_CHARS per page).
FETCH_CONCURRENCY = 3


class ResearchSearchInput(CommandInput):
    query: str
    notebook_id: str
    count: int = 10
    language: Optional[str] = None
    time_range: Optional[str] = None


class ResearchSearchOutput(CommandOutput):
    """Pollable result: GET /api/research/candidates/{job_id} reads it back."""

    success: bool
    query: str
    session_id: str
    candidate_ids: List[str] = []
    candidate_count: int = 0
    failed_count: int = 0


class ResearchImportInput(CommandInput):
    notebook_id: str
    candidate_ids: List[str]
    embed: bool = False


class ResearchImportOutput(CommandOutput):
    success: bool
    created: int = 0
    failed: int = 0


def _build_mcp_client() -> McpClient:
    """Single construction point from configuration; tests patch this factory."""
    return McpClient(MCP_ORCHESTRATOR_URL, MCP_ORCHESTRATOR_KEY)


@command(
    "research_search",
    app="open_notebook",
    retry={
        "max_attempts": 3,
        "wait_strategy": "exponential_jitter",
        "wait_min": 2,
        "wait_max": 30,
        "stop_on": [ValueError, ConfigurationError],
        "retry_log_level": "debug",
    },
)
async def research_search_command(
    input_data: ResearchSearchInput,
) -> ResearchSearchOutput:
    """Search the web and persist one research_candidate per unique hit.

    Retry semantics per spec §5: a failed ``search`` (transport down, auth,
    session loss) propagates so the job retries, never lingering queued; a
    fetch that fails for isolated pages leaves those candidates as
    ``fetch_status=failed`` and the job completes.
    """
    query = input_data.query.strip()
    if not query:
        raise ValueError("Research query is empty")

    # Fail fast on a missing notebook: NotFoundError is a permanent error, so
    # the job ends without retrying a doomed input.
    await Notebook.get(input_data.notebook_id)

    client = _build_mcp_client()
    try:
        hits = await client.search(
            query,
            count=input_data.count,
            language=input_data.language,
            time_range=input_data.time_range,
        )
        persisted = await _persist_candidates(query, hits, client)
    finally:
        await client.aclose()

    logger.info(
        "Research search completed: {} hits, {} fetched, {} failed",
        len(hits),
        persisted.candidate_count - persisted.failed_count,
        persisted.failed_count,
    )
    return persisted


async def _persist_candidates(
    query: str, hits: List[CandidateDraft], client: McpClient
) -> ResearchSearchOutput:
    """Fetch every unique hit (capped concurrency) and persist the candidates."""
    session_id = str(uuid.uuid4())

    # Within-session dedupe by normalized URL: trivially different spellings
    # of the same link produce a single candidate. Cross-job duplicates are
    # handled at import time (spec §5 / acceptance #3).
    unique_by_url: dict[str, CandidateDraft] = {}
    for hit in hits:
        if not hit.url:
            continue  # defensive: a draft without a URL cannot be fetched
        key = normalize_source_url(hit.url)
        if key in unique_by_url:
            logger.debug("Duplicate URL within session, skipping: {}", hit.url)
            continue
        unique_by_url[key] = hit

    semaphore = asyncio.Semaphore(FETCH_CONCURRENCY)
    transport_failures: List[ExternalServiceError] = []

    async def fetch_one(
        hit: CandidateDraft,
    ) -> Tuple[CandidateDraft, Optional[FetchedText]]:
        async with semaphore:
            try:
                return hit, await client.fetch_text(hit.url)
            except McpToolError as exc:
                # The tool ran and could not load that page: per-candidate
                # failure, not a server outage.
                logger.warning("Page fetch failed for {}: {}", hit.url, exc)
                return hit, None
            except ExternalServiceError as exc:
                # Transport-level: remember it — a total outage escalates below.
                logger.warning("Fetch transport failure for {}: {}", hit.url, exc)
                transport_failures.append(exc)
                return hit, None
            except Exception as exc:  # unexpected; never lose the candidate
                logger.warning("Unexpected fetch failure for {}: {}", hit.url, exc)
                return hit, None

    fetched_pairs = await asyncio.gather(
        *(fetch_one(hit) for hit in unique_by_url.values())
    )

    got_text = any(text for _, text in fetched_pairs if text is not None)
    if not got_text and transport_failures:
        # Every page (possibly zero pages) failed at the transport level: the
        # orchestrator itself is broken/down. Propagate so the command retry
        # policy kicks in (spec §5: never a job stuck queued or quietly empty).
        raise transport_failures[0]

    candidate_ids: List[str] = []
    failed_count = 0
    for hit, fetched in fetched_pairs:
        full_text = fetched.text if fetched is not None else None
        if full_text is None:
            failed_count += 1
        title = (fetched.title if fetched else None) or hit.title
        excerpt = hit.snippet or (full_text[:200] if full_text else None)
        candidate = ResearchCandidate(
            session_id=session_id,
            url=hit.url,
            domain=domain_of(hit.url),
            title=title,
            # Spec §4.4: the search snippet first, else the first ~200 chars
            # of the fetched text.
            excerpt=excerpt,
            full_text=full_text,
            # Duplicate check against existing sources at search time (§4.5);
            # import still re-checks fresh state.
            already_imported=bool(
                await find_duplicate_sources(source_type="link", url=hit.url)
            ),
        )
        await candidate.save()
        candidate_ids.append(str(candidate.id))

    return ResearchSearchOutput(
        success=True,
        query=query,
        session_id=session_id,
        candidate_ids=candidate_ids,
        candidate_count=len(candidate_ids),
        failed_count=failed_count,
    )


@command(
    "research_import",
    app="open_notebook",
    retry={
        "max_attempts": 2,
        "wait_strategy": "exponential_jitter",
        "wait_min": 2,
        "wait_max": 15,
        "stop_on": [ValueError, ConfigurationError, NotFoundError],
        "retry_log_level": "debug",
    },
)
async def research_import_command(
    input_data: ResearchImportInput,
) -> ResearchImportOutput:
    """Turn selected candidates into sources; never create an empty source.

    A candidate whose text is empty/missing is refused (marked in the failed
    count) rather than saved blank; an already-imported URL is skipped via the
    fresh duplicate lookup. A candidate deleted between search and import is
    permanent (NotFoundError in stop_on): the job fails without retrying the
    whole batch (spec §5). ``process_source`` is intentionally never used —
    ``full_text`` already holds the extracted text.
    """
    created = 0
    failed = 0

    # Fail fast on a missing notebook.
    await Notebook.get(input_data.notebook_id)

    for candidate_id in input_data.candidate_ids:
        # NotFoundError here is permanent per §5 (deleted while queued).
        candidate = await ResearchCandidate.get(candidate_id)
        if not candidate.full_text or not candidate.full_text.strip():
            failed += 1
            continue
        try:
            # Same guard as the link-source path (§7). Private/localhost URLs
            # are intentionally allowed (validate_url is not a hard SSRF block).
            await validate_url(candidate.url, "source")
        except ValueError as exc:
            logger.warning(
                "Candidate {} rejected by URL validation: {}", candidate_id, exc
            )
            failed += 1
            continue

        duplicates = await find_duplicate_sources(source_type="link", url=candidate.url)
        if duplicates:
            # Fresh state, so a source imported elsewhere since the search is
            # honoured even if the stored already_imported flag is stale.
            candidate.already_imported = True
            await candidate.save()
            failed += 1
            continue

        source = Source(
            title=candidate.title or fallback_source_title(url=candidate.url),
            asset=Asset(url=candidate.url),
            full_text=candidate.full_text,
        )
        await source.save()
        await source.add_to_notebook(input_data.notebook_id)
        if input_data.embed:
            # Reuse of the existing pipeline: vectorize submits embed_source.
            job_id = await source.vectorize()
            logger.info("Embed job submitted for source {}: {}", source.id, job_id)

        candidate.selected = True
        candidate.source_id = str(source.id)
        candidate.already_imported = True
        await candidate.save()
        created += 1
        logger.info(
            "Imported candidate {} as source {} (embed={})",
            candidate_id,
            source.id,
            input_data.embed,
        )

    if failed:
        logger.warning(
            "Research import finished with {} created and {} refused candidates",
            created,
            failed,
        )
    return ResearchImportOutput(success=True, created=created, failed=failed)
