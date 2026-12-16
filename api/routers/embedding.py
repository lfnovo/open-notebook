from fastapi import APIRouter, HTTPException
from loguru import logger

from api.models import EmbedRequest, EmbedResponse
from open_notebook.ai.models import model_manager
from open_notebook.domain.notebook import Note, Source
from open_notebook.exceptions import (
    InvalidInputError,
    NotFoundError,
    OpenNotebookError,
)

router = APIRouter()


@router.post("/embed", response_model=EmbedResponse)
async def embed_content(embed_request: EmbedRequest):
    """Embed content for vector search."""
    try:
        # Check if embedding model is available
        if not await model_manager.get_embedding_model():
            raise HTTPException(
                status_code=400,
                detail="No embedding model configured. Please configure one in the Models section.",
            )

        item_id = embed_request.item_id
        item_type = embed_request.item_type.lower()

        # Validate item type
        if item_type not in ["source", "note"]:
            raise HTTPException(
                status_code=400, detail="Item type must be either 'source' or 'note'"
            )

        if "\x00" in item_id:
            raise InvalidInputError(
                "Command input contains a NUL byte (\\x00), "
                "which the database can't store"
            )

        logger.info(f"Using domain model path for {item_type} {item_id}")

        command_id = None

        # Get the item and submit embedding job
        if item_type == "source":
            source_item = await Source.get(item_id)

            # Same refusal as POST /sources/{id}/insights: there is nothing
            # to embed, and vectorize() would raise a plain ValueError (500).
            if not source_item.full_text or not source_item.full_text.strip():
                raise InvalidInputError("Source has no text content")

            # Submit embed_source job (returns command_id for tracking)
            command_id = await source_item.vectorize()
            message = "Source embedding job submitted"

        elif item_type == "note":
            note_item = await Note.get(item_id)

            # Note.save() internally submits embed_note command and
            # returns command_id. Unlike Source.vectorize(), save()'s
            # embed submission is best-effort (a hiccup there shouldn't
            # fail an otherwise-successful note save) - but this
            # endpoint's whole point is submitting the embedding job,
            # so a submission failure here (content present, no
            # command_id) must still surface as a failure.
            command_id = await note_item.save()
            if not command_id and note_item.content and note_item.content.strip():
                raise HTTPException(
                    status_code=500, detail="Failed to submit note embedding job"
                )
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
    except NotFoundError as e:
        raise InvalidInputError(f"{embed_request.item_type} not found") from e
    except OpenNotebookError:
        raise
    except Exception as e:
        logger.error(
            f"Error embedding {embed_request.item_type} {embed_request.item_id}: {str(e)}"
        )
        raise HTTPException(
            status_code=500, detail=f"Error embedding content: {str(e)}"
        )
