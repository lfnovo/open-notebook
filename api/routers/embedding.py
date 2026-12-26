from typing import Optional

from fastapi import APIRouter, HTTPException
from loguru import logger

from api.command_service import reject_nul_bytes
from api.models import EmbedRequest, EmbedResponse
from api.routers._references import body_reference
from open_notebook.ai.models import model_manager
from open_notebook.domain.notebook import Note, Source
from open_notebook.exceptions import InvalidInputError, OpenNotebookError

router = APIRouter()


@router.post("/embed", response_model=EmbedResponse)
async def embed_content(embed_request: EmbedRequest):
    """Embed content for vector search."""
    try:
        item_id = embed_request.item_id
        item_type = embed_request.item_type.lower()

        # Validate item type
        if item_type not in ["source", "note"]:
            raise HTTPException(
                status_code=400, detail="Item type must be either 'source' or 'note'"
            )

        reject_nul_bytes(item_id)

        detail = f"{embed_request.item_type} not found"
        # ObjectModel.get resolves the table from the ID even on a subclass.
        if not item_id.startswith(f"{item_type}:"):
            raise InvalidInputError(detail)

        if not await model_manager.get_embedding_model():
            raise HTTPException(
                status_code=400,
                detail="No embedding model configured. Please configure one in the Models section.",
            )

        # Get the item and submit embedding job
        command_id: Optional[str]
        if item_type == "source":
            source_item = await body_reference(Source.get(item_id), detail)

            # Same refusal as POST /sources/{id}/insights: there is nothing
            # to embed, and vectorize() would raise a plain ValueError (500).
            if not source_item.full_text or not source_item.full_text.strip():
                raise InvalidInputError("Source has no text content")

            # Submit embed_source job (returns command_id for tracking)
            command_id = await source_item.vectorize()
            message = "Source embedding job submitted"

        else:
            note_item = await body_reference(Note.get(item_id), detail)

            command_id = await note_item.vectorize()
            message = "Note embedding job submitted"

        return EmbedResponse(
            success=True,
            message=message,
            item_id=item_id,
            item_type=item_type,
            command_id=command_id,
        )

    except HTTPException:
        raise
    except OpenNotebookError:
        raise
    except Exception as e:
        logger.error(
            f"Error embedding {embed_request.item_type} {embed_request.item_id}: {str(e)}"
        )
        raise HTTPException(
            status_code=500, detail=f"Error embedding content: {str(e)}"
        )
