from typing import Any, Dict, List, Optional

from fastapi import APIRouter, HTTPException
from loguru import logger
from pydantic import BaseModel, Field, ValidationError

from open_notebook.ai.models import Model
from open_notebook.database.repository import ensure_record_id, repo_query
from open_notebook.exceptions import (
    ConfigurationError,
    InvalidInputError,
    NotFoundError,
    OpenNotebookError,
    as_name_conflict,
    invalid_input,
    name_conflict,
)
from open_notebook.podcasts.full_duplex import (
    VoiceModelRef,
    full_duplex_profile_problem,
)
from open_notebook.podcasts.models import SpeakerProfile

router = APIRouter()


class SpeakerProfileResponse(BaseModel):
    id: str
    name: str
    description: str
    voice_model: Optional[str] = None
    speakers: List[Dict[str, Any]]


async def _speaker_profile_named(name: str, exclude_id: Optional[str] = None) -> bool:
    """Whether a speaker profile already holds this name.

    Pre-checks the unique index the way models.py does before creating a model,
    so the 409 does not depend on the SurrealDB driver passing the rejection
    message back intact. `exclude_id` leaves a profile's own name alone when it
    is renamed to itself.
    """
    rows = await repo_query(
        "SELECT id FROM speaker_profile WHERE name = $name LIMIT 1", {"name": name}
    )
    for row in rows or []:
        if exclude_id is None or str(row.get("id", "")) != exclude_id:
            return True
    return False


def _profile_to_response(profile: SpeakerProfile) -> SpeakerProfileResponse:
    return SpeakerProfileResponse(
        id=str(profile.id),
        name=profile.name,
        description=profile.description or "",
        voice_model=profile.voice_model,
        speakers=profile.speakers,
    )


@router.get("/speaker-profiles", response_model=List[SpeakerProfileResponse])
async def list_speaker_profiles():
    """List all available speaker profiles"""
    try:
        profiles = await SpeakerProfile.get_all(order_by="name asc")
        return [_profile_to_response(p) for p in profiles]
    except HTTPException:
        raise
    except OpenNotebookError:
        raise
    except Exception as e:
        logger.error(f"Failed to fetch speaker profiles: {e}")
        raise HTTPException(status_code=500, detail="Failed to fetch speaker profiles")


@router.get("/speaker-profiles/{profile_name}", response_model=SpeakerProfileResponse)
async def get_speaker_profile(profile_name: str):
    """Get a specific speaker profile by name"""
    try:
        profile = await SpeakerProfile.get_by_name(profile_name)

        if not profile:
            raise HTTPException(
                status_code=404, detail=f"Speaker profile '{profile_name}' not found"
            )

        return _profile_to_response(profile)

    except HTTPException:
        raise
    except OpenNotebookError:
        raise
    except Exception as e:
        logger.error(f"Failed to fetch speaker profile '{profile_name}': {e}")
        raise HTTPException(status_code=500, detail="Failed to fetch speaker profile")


class SpeakerProfileCreate(BaseModel):
    name: str = Field(..., description="Unique profile name")
    description: str = Field("", description="Profile description")
    voice_model: Optional[str] = Field(None, description="Model record ID for TTS")
    speakers: List[Dict[str, Any]] = Field(
        ..., description="Array of speaker configurations"
    )


async def _load_voice_model(model_id: Any) -> VoiceModelRef:
    if (
        not isinstance(model_id, str)
        or not model_id.startswith("model:")
        or not model_id[len("model:") :]
    ):
        raise InvalidInputError(f"Invalid voice model id: {model_id}")
    try:
        ensure_record_id(model_id)
    except Exception:
        raise InvalidInputError(f"Invalid voice model id: {model_id}")
    model = await Model.get(model_id)
    if model.type != "text_to_speech":
        raise ConfigurationError("voice_model must be a text-to-speech model")
    return VoiceModelRef(model_id, model.provider, model.name)


async def _validate_voice_models(
    voice_model: Optional[str], speakers: List[Dict[str, Any]]
) -> None:
    profile_model = (
        await _load_voice_model(voice_model) if voice_model is not None else None
    )
    overrides = [
        await _load_voice_model(s["voice_model"])
        for s in speakers
        if s.get("voice_model") is not None
    ]
    # Without its own voice model the profile uses the default one, which is
    # checked at generation time instead.
    problem = full_duplex_profile_problem(profile_model, len(speakers), overrides)
    if problem:
        raise InvalidInputError(problem)


@router.post("/speaker-profiles", response_model=SpeakerProfileResponse)
async def create_speaker_profile(profile_data: SpeakerProfileCreate):
    """Create a new speaker profile"""
    try:
        await _validate_voice_models(profile_data.voice_model, profile_data.speakers)
        if await _speaker_profile_named(profile_data.name):
            raise name_conflict("speaker profile", profile_data.name)
        profile = SpeakerProfile(
            name=profile_data.name,
            description=profile_data.description,
            voice_model=profile_data.voice_model,
            speakers=profile_data.speakers,
        )

        await profile.save()
        return _profile_to_response(profile)

    except HTTPException:
        raise
    except OpenNotebookError:
        raise
    except ValidationError as e:
        raise invalid_input(e, "speaker profile") from e
    except Exception as e:
        conflict = as_name_conflict(e, "speaker profile", profile_data.name)
        if conflict is not None:
            raise conflict from e
        logger.error(f"Failed to create speaker profile: {e}")
        raise HTTPException(status_code=500, detail="Failed to create speaker profile")


@router.put("/speaker-profiles/{profile_id}", response_model=SpeakerProfileResponse)
async def update_speaker_profile(profile_id: str, profile_data: SpeakerProfileCreate):
    """Update an existing speaker profile"""
    try:
        profile = await SpeakerProfile.get(profile_id)

        if not profile:
            raise HTTPException(
                status_code=404, detail=f"Speaker profile '{profile_id}' not found"
            )

        # Validate what will be stored: an omitted voice_model keeps the
        # current one, which the new speakers must still fit.
        if "voice_model" in profile_data.model_fields_set:
            voice_model = profile_data.voice_model
        else:
            voice_model = str(profile.voice_model) if profile.voice_model else None
            if voice_model:
                try:
                    await Model.get(voice_model)
                except NotFoundError:
                    # A deleted model the request didn't mention: generation
                    # handles a dangling id, so don't fail this update on it.
                    voice_model = None
        await _validate_voice_models(voice_model, profile_data.speakers)
        update_data = profile_data.model_dump(exclude_unset=True)
        if "name" in update_data and await _speaker_profile_named(
            update_data["name"], str(profile.id)
        ):
            raise name_conflict("speaker profile", update_data["name"])
        for field, value in update_data.items():
            setattr(profile, field, value)

        await profile.save()
        return _profile_to_response(profile)

    except HTTPException:
        raise
    except OpenNotebookError:
        raise
    except ValidationError as e:
        raise invalid_input(e, "speaker profile") from e
    except Exception as e:
        conflict = as_name_conflict(e, "speaker profile", profile_data.name)
        if conflict is not None:
            raise conflict from e
        logger.error(f"Failed to update speaker profile: {e}")
        raise HTTPException(status_code=500, detail="Failed to update speaker profile")


@router.delete("/speaker-profiles/{profile_id}")
async def delete_speaker_profile(profile_id: str):
    """Delete a speaker profile"""
    try:
        profile = await SpeakerProfile.get(profile_id)

        if not profile:
            raise HTTPException(
                status_code=404, detail=f"Speaker profile '{profile_id}' not found"
            )

        await profile.delete()

        return {"message": "Speaker profile deleted successfully"}

    except HTTPException:
        raise
    except OpenNotebookError:
        raise
    except Exception as e:
        logger.error(f"Failed to delete speaker profile: {e}")
        raise HTTPException(status_code=500, detail="Failed to delete speaker profile")


@router.post(
    "/speaker-profiles/{profile_id}/duplicate", response_model=SpeakerProfileResponse
)
async def duplicate_speaker_profile(profile_id: str):
    """Duplicate a speaker profile"""
    try:
        original = await SpeakerProfile.get(profile_id)

        if not original:
            raise HTTPException(
                status_code=404, detail=f"Speaker profile '{profile_id}' not found"
            )

        await _validate_voice_models(original.voice_model, original.speakers)
        duplicate = SpeakerProfile(
            name=f"{original.name} - Copy",
            description=original.description,
            voice_model=original.voice_model,
            speakers=original.speakers,
        )

        await duplicate.save()
        return _profile_to_response(duplicate)

    except HTTPException:
        raise
    except OpenNotebookError:
        raise
    except Exception as e:
        logger.error(f"Failed to duplicate speaker profile: {e}")
        raise HTTPException(
            status_code=500, detail="Failed to duplicate speaker profile"
        )
