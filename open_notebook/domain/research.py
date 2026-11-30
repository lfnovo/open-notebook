"""Research candidate domain model (deep research, spec §4.4).

A ``research_candidate`` is one durable web hit of a search session, so the
search and import jobs never have to re-scrape: the search command fills
``full_text`` at search time and the import command reads it back.
"""

from typing import ClassVar, List, Optional, Union
from urllib.parse import urlparse

from loguru import logger
from pydantic import field_validator
from surrealdb import RecordID

from open_notebook.database.repository import ensure_record_id, repo_query
from open_notebook.domain.base import ObjectModel
from open_notebook.exceptions import DatabaseOperationError, InvalidInputError


def domain_of(url: str) -> str:
    """Lowercased hostname of ``url`` for display and grouping; '' without one.

    Never raises: a malformed URL yields an empty domain, matching the
    fail-open style of the URL normalization helper.
    """
    try:
        return (urlparse(url).hostname or "").lower()
    except Exception:
        return ""


def fetch_status(full_text: Optional[str]) -> str:
    """Derive ``fetch_status`` (spec §4.3: ok | empty | failed) from the text.

    ``None`` means the fetch failed, ``""`` that the page fetched but carried
    no text, and non-empty text is a successful fetch.
    """
    if full_text is None:
        return "failed"
    return "ok" if full_text.strip() else "empty"


class ResearchCandidate(ObjectModel):
    """One web hit from a research search session."""

    table_name: ClassVar[str] = "research_candidate"
    session_id: str
    url: str
    title: Optional[str] = None
    domain: str = ""
    excerpt: Optional[str] = None
    full_text: Optional[str] = None
    selected: bool = False
    already_imported: bool = False
    source_id: Optional[Union[str, RecordID]] = None

    @field_validator("id", mode="before")
    @classmethod
    def parse_id(cls, value):
        """Parse id field to handle both string and RecordID inputs."""
        if value is None:
            return None
        if not value:
            return None
        if isinstance(value, RecordID):
            return str(value)
        return str(value)

    @field_validator("source_id", mode="before")
    @classmethod
    def parse_source_id(cls, value):
        """Keep the source link a RecordID, like Source.command does."""
        if isinstance(value, str) and value:
            return ensure_record_id(value)
        return value

    @field_validator("url")
    @classmethod
    def url_must_not_be_empty(cls, value: str) -> str:
        if not value or not value.strip():
            raise InvalidInputError("Research candidate URL cannot be empty")
        return value

    @classmethod
    async def get_by_ids(cls, ids: List[str]) -> List["ResearchCandidate"]:
        """Fetch candidates by their record ids, in insertion order.

        Kept explicit (not ObjectModel.get per id) because the candidates
        poll endpoint loads many candidates of one job in a single query.
        """
        if not ids:
            return []
        try:
            rows = await repo_query(
                "SELECT * FROM research_candidate WHERE id IN $ids"
                " ORDER BY created ASC",
                {"ids": [ensure_record_id(candidate_id) for candidate_id in ids]},
            )
        except Exception as e:
            logger.error(f"Error fetching research candidates: {str(e)}")
            logger.exception(e)
            raise DatabaseOperationError("Failed to fetch research candidates")
        candidates = []
        for row in rows:
            candidates.append(cls(**row))
        return candidates
