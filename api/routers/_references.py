"""Resolve IDs supplied in request bodies and forms."""

from typing import Awaitable, Optional, TypeVar

from open_notebook.exceptions import InvalidInputError, NotFoundError

T = TypeVar("T")


async def body_reference(lookup: Awaitable[T], detail: Optional[str] = None) -> T:
    """Translate only the referenced record's absence, preserving the API detail."""
    try:
        return await lookup
    except NotFoundError as exc:
        raise InvalidInputError(detail or str(exc)) from exc
