"""Web research endpoints (deep research, spec §4.3).

Both POST endpoints submit a worker command and answer immediately with the
job id (fire-and-forget); the client polls ``GET /api/research/candidates/{job_id}``
for the persisted candidates. Candidate URLs are displayed, never fetched here:
the orchestrator remains the only fetcher of web content.
"""

from typing import Any, Dict

from fastapi import APIRouter, HTTPException
from loguru import logger
from surreal_commands import CommandStatus

from api.command_service import CommandService
from api.models import (
    ResearchCandidateResponse,
    ResearchCandidatesResponse,
    ResearchImportRequest,
    ResearchJobResponse,
    ResearchSearchRequest,
)
from open_notebook.domain.research import ResearchCandidate, fetch_status
from open_notebook.exceptions import OpenNotebookError

router = APIRouter()


@router.post(
    "/research/search",
    response_model=ResearchJobResponse,
    status_code=201,
)
async def start_research_search(payload: ResearchSearchRequest) -> ResearchJobResponse:
    """Queue a web search; poll the candidates endpoint with the returned job id."""
    job_id = await CommandService.submit_command_job(
        "open_notebook",
        "research_search",
        payload.model_dump(),
    )
    logger.info(
        "Research search queued: job {} for notebook {}", job_id, payload.notebook_id
    )
    return ResearchJobResponse(job_id=job_id, status=CommandStatus.NEW.value)


@router.post(
    "/research/import",
    response_model=ResearchJobResponse,
    status_code=202,
)
async def start_research_import(payload: ResearchImportRequest) -> ResearchJobResponse:
    """Queue the import of selected candidates into sources."""
    job_id = await CommandService.submit_command_job(
        "open_notebook",
        "research_import",
        payload.model_dump(),
    )
    logger.info(
        "Research import queued: job {} ({} candidates)",
        job_id,
        len(payload.candidate_ids),
    )
    return ResearchJobResponse(job_id=job_id, status=CommandStatus.NEW.value)


@router.get(
    "/research/candidates/{job_id}",
    response_model=ResearchCandidatesResponse,
)
async def get_research_candidates(job_id: str) -> ResearchCandidatesResponse:
    """Poll the candidates of a finished (or running) research search job."""
    try:
        job = await CommandService.get_command_status(job_id)
        if job["status"] == "unknown":
            raise HTTPException(
                status_code=404, detail=f"Research job {job_id} not found"
            )
        result: Dict[str, Any] = job.get("result") or {}
        candidate_ids = result.get("candidate_ids") or []
        rows = await ResearchCandidate.get_by_ids(candidate_ids)
    except HTTPException:
        raise
    except OpenNotebookError:
        # Typed domain errors reach the global handlers (e.g. DatabaseOperationError).
        raise
    except Exception as e:
        logger.error(f"Error fetching research candidates for job {job_id}: {e}")
        raise HTTPException(
            status_code=500, detail="Failed to fetch research candidates"
        )

    candidates = [
        ResearchCandidateResponse(
            id=str(row.id),
            url=row.url,
            title=row.title,
            domain=row.domain,
            excerpt=row.excerpt,
            already_imported=row.already_imported,
            fetch_status=fetch_status(row.full_text),
        )
        for row in rows
    ]
    # CommandStatus is a str-Enum: str() yields "CommandStatus.COMPLETED".
    # The API contract (and the frontend polling set) wants the bare value.
    raw_status = job["status"]
    status = (
        raw_status.value if isinstance(raw_status, CommandStatus) else str(raw_status)
    )
    return ResearchCandidatesResponse(
        query=result.get("query"),
        status=status,
        candidates=candidates,
    )
