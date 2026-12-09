import time
import uuid
from pathlib import Path
from typing import Optional

from loguru import logger
from surreal_commands import CommandInput, CommandOutput, command

from open_notebook.ai.gradium import api_root, connection_settings
from open_notebook.ai.models import DefaultModels, Model
from open_notebook.config import PODCASTS_FOLDER
from open_notebook.database.repository import ensure_record_id, repo_query
from open_notebook.exceptions import NotFoundError
from open_notebook.podcasts.audio_paths import to_relative_audio_path
from open_notebook.podcasts.models import (
    EpisodeProfile,
    PodcastEpisode,
    SpeakerProfile,
    _resolve_model_config,
)
from open_notebook.podcasts.multistream import (
    VoiceModelRef,
    create_multistream_podcast,
    multistream_profile_problem,
    uses_multistream,
)
from open_notebook.utils.model_utils import full_model_dump

try:
    from podcast_creator import configure, create_podcast
except ImportError as e:
    logger.error(f"Failed to import podcast_creator: {e}")
    raise ValueError("podcast_creator library not available")


def build_episode_output_dir(
    podcasts_folder: str = PODCASTS_FOLDER,
) -> tuple[str, Path]:
    """Build a filesystem-safe output directory path for a podcast episode.

    Uses a UUID as the directory name so the path is safe regardless of
    what the user typed as episode name (spaces, special chars, etc.).

    Builds under PODCASTS_FOLDER — the same root to_relative_audio_path()
    validates against at write time (#1030) — so the two can't drift apart.

    Returns:
        A tuple of (episode_dir_name, output_dir_path).
    """
    episode_dir_name = str(uuid.uuid4())
    output_dir = Path(podcasts_folder) / "episodes" / episode_dir_name
    return episode_dir_name, output_dir


def explain_generation_failure(error_msg: str) -> Optional[str]:
    """Map a podcast-generation failure to an actionable hint, or None.

    Ordered most specific first. The GPT-5 extended-thinking hint used to be
    the only one, so the two most common real failures got either nothing
    (`Invalid speaker name`) or advice about the wrong provider - a truncated
    Gemini response was told to switch to gpt-4o (#1238).
    """
    if "Invalid speaker name" in error_msg:
        return (
            "The transcript model returned a speaker name that is not in the "
            "speaker profile - usually a placeholder copied from the prompt "
            'such as "..." rather than an invented person. Speaker names must '
            "match the profile exactly. Retrying the episode often succeeds, "
            "since each attempt is a fresh sample."
        )

    if "Voice name" in error_msg and "not supported" in error_msg:
        return (
            "The speaker profile's voice_id is not valid for its TTS model. "
            "Check the speaker profile voices in Podcasts -> Profiles against the ones "
            "your voice model provides (the profiles seeded on install use "
            "OpenAI voice names)."
        )

    if "Requested entity was not found" in error_msg:
        return (
            "Google returns this for any resource it cannot find, without "
            "naming which one. Two candidates, likeliest first: a speaker "
            "profile voice_id that its TTS model doesn't provide (the profiles "
            "seeded on install use OpenAI voice names, which Gemini voice "
            "models reject with exactly this message), or a model id in the "
            "episode profile that doesn't exist for its provider. If the "
            "transcript finished and the failure came during audio, it is the "
            "voice."
        )

    if "Invalid json output" in error_msg or "Expecting value" in error_msg:
        return (
            "The model's response could not be parsed as JSON. Two common "
            "causes: (1) the response was truncated - podcast-creator requests "
            "up to 8192 output tokens per outline or transcript step unless the "
            "episode profile sets max_tokens; if the model stops earlier (a "
            "lower output limit, or a token-expensive language), set max_tokens "
            "to its limit or use fewer and shorter segments; (2) a model using "
            "extended thinking (e.g. "
            "GPT-5) put all of its output inside <think> tags, leaving nothing "
            "to parse - try gpt-4o, gpt-4o-mini or gpt-4-turbo instead."
        )

    return None


def pick_voice_model(
    profile_name: str,
    profile_voice_model: Optional[str],
    default_voice_model: Optional[str],
) -> str:
    """
    Pick the TTS model for a speaker profile.

    The profile's own voice model wins. Without one, the Default
    Text-to-Speech Model from Manage -> Models is used. Raises
    ValueError (a permanent failure, no retry) when neither is set.
    """

    if profile_voice_model:
        return str(profile_voice_model)

    if default_voice_model:
        return str(default_voice_model)

    raise ValueError(
        f"Speaker profile '{profile_name}' has no voice model configured and no "
        "default Text-to-Speech model is set. Select a voice model in the speaker "
        "profile, or set a default Text-to-Speech model in Manage -> Models."
    )


async def check_voice_models(
    speaker_profile: SpeakerProfile, voice_model_id: str, tts_provider: str
) -> None:
    """
    Fail before any LLM call when the profile's voices can't work together.

    Only Gradium multistream has rules here (at most three speakers, no
    per-speaker voice models); every other combination passes. Raises
    ValueError (a permanent failure, no retry).
    """
    overrides = []
    for speaker in speaker_profile.speakers:
        override_id = speaker.get("voice_model")
        if not override_id:
            continue
        try:
            model = await Model.get(str(override_id))
        except NotFoundError:
            # A deleted override is skipped at generation too. Other errors
            # (database) propagate: validating against a guess would let an
            # incompatible override through.
            logger.warning(f"Ignoring deleted voice model {override_id}")
            continue
        overrides.append(VoiceModelRef(str(override_id), model.provider))

    problem = multistream_profile_problem(
        VoiceModelRef(voice_model_id, tts_provider),
        len(speaker_profile.speakers),
        overrides,
    )
    if problem:
        raise ValueError(f"Speaker profile '{speaker_profile.name}': {problem}")


class PodcastGenerationInput(CommandInput):
    episode_profile: str
    # Speaker profile record ID or name (the API boundary resolves the
    # user-facing name to a record ID before submitting; both are accepted
    # here for robustness).
    speaker_profile: Optional[str] = None
    episode_name: str
    content: str
    briefing_suffix: Optional[str] = None


class PodcastGenerationOutput(CommandOutput):
    success: bool
    episode_id: Optional[str] = None
    audio_file_path: Optional[str] = None
    transcript: Optional[dict] = None
    outline: Optional[dict] = None
    processing_time: float
    error_message: Optional[str] = None


@command("generate_podcast", app="open_notebook", retry={"max_attempts": 1})
async def generate_podcast_command(
    input_data: PodcastGenerationInput,
) -> PodcastGenerationOutput:
    """
    Real podcast generation using podcast-creator library with Episode Profiles
    """
    start_time = time.time()

    try:
        logger.info(
            f"Starting podcast generation for episode: {input_data.episode_name}"
        )
        logger.info(f"Using episode profile: {input_data.episode_profile}")

        # 1. Load Episode and Speaker profiles from SurrealDB
        episode_profile = await EpisodeProfile.get_by_name(input_data.episode_profile)
        if not episode_profile:
            raise ValueError(
                f"Episode profile '{input_data.episode_profile}' not found"
            )

        # Honor the explicitly requested speaker profile when provided,
        # falling back to the episode profile's configured speaker
        # (a speaker_profile record ID since migration 20, None when the
        # referenced profile no longer exists).
        speaker_ref = input_data.speaker_profile or episode_profile.speaker_config
        if not speaker_ref:
            raise ValueError(
                f"Episode profile '{episode_profile.name}' has no speaker "
                "profile configured. Please update the profile to select a "
                "speaker profile."
            )
        speaker_profile = await SpeakerProfile.resolve(speaker_ref)
        if not speaker_profile:
            if input_data.speaker_profile:
                raise ValueError(f"Speaker profile '{speaker_ref}' not found")
            raise ValueError(
                f"Episode profile '{episode_profile.name}' references a "
                "speaker profile that no longer exists. Please update the "
                "profile to select a speaker profile."
            )

        logger.info(f"Loaded episode profile: {episode_profile.name}")
        logger.info(f"Loaded speaker profile: {speaker_profile.name}")

        # Create the episode before anything below can fail, so a failure
        # (missing or unresolvable model, provider error) shows up as a
        # failed episode in the list instead of nothing at all (#1400).
        briefing = episode_profile.default_briefing
        if input_data.briefing_suffix:
            briefing += f"\n\nAdditional instructions: {input_data.briefing_suffix}"

        episode = PodcastEpisode(
            name=input_data.episode_name,
            episode_profile=full_model_dump(episode_profile.model_dump()),
            speaker_profile=full_model_dump(speaker_profile.model_dump()),
            command=ensure_record_id(input_data.execution_context.command_id)
            if input_data.execution_context
            else None,
            briefing=briefing,
            content=input_data.content,
            audio_file=None,
            transcript=None,
            outline=None,
        )
        await episode.save()

        # 2. Validate that model registry fields are populated
        if not episode_profile.outline_llm:
            raise ValueError(
                f"Episode profile '{episode_profile.name}' has no outline model configured. "
                "Please update the profile to select an outline model."
            )
        if not episode_profile.transcript_llm:
            raise ValueError(
                f"Episode profile '{episode_profile.name}' has no transcript model configured. "
                "Please update the profile to select a transcript model."
            )

        # The selected profile's own voice model wins; without one, fall back
        # to the Default Text-to-Speech Model.
        defaults = await DefaultModels.get_instance()
        default_tts_model = defaults.default_text_to_speech_model
        voice_model_id = pick_voice_model(
            speaker_profile.name, speaker_profile.voice_model, default_tts_model
        )

        # 3. Resolve model configs with credentials
        (
            outline_provider,
            outline_model_name,
            outline_config,
        ) = await episode_profile.resolve_outline_config()
        (
            transcript_provider,
            transcript_model_name,
            transcript_config,
        ) = await episode_profile.resolve_transcript_config()
        (
            tts_provider,
            tts_model_name,
            tts_config,
        ) = await _resolve_model_config(voice_model_id)

        logger.info(
            f"Resolved models - outline: {outline_provider}/{outline_model_name}, "
            f"transcript: {transcript_provider}/{transcript_model_name}, "
            f"tts: {tts_provider}/{tts_model_name}"
        )
        await check_voice_models(speaker_profile, voice_model_id, tts_provider)
        if uses_multistream(tts_provider):
            # Missing key or bad base URL: fail before the LLM calls too.
            _, gradium_base_url = await connection_settings(tts_config)
            api_root(gradium_base_url)

        # 4. Load all profiles and configure podcast-creator
        episode_profiles = await repo_query("SELECT * FROM episode_profile")
        speaker_profiles = await repo_query("SELECT * FROM speaker_profile")

        # Transform the surrealdb array into a dictionary for podcast-creator
        episode_profiles_dict = {
            profile["name"]: profile for profile in episode_profiles
        }
        speaker_profiles_dict = {
            profile["name"]: profile for profile in speaker_profiles
        }

        # Map speaker_profile record ID -> name so podcast-creator keeps
        # receiving speaker names (its EpisodeProfile.speaker_config is a
        # required non-empty name string, cross-referenced against the
        # speakers config keyed by name).
        speaker_name_by_id = {
            str(profile["id"]): profile["name"] for profile in speaker_profiles
        }

        # 5. Inject resolved model configs into profile dicts
        # Resolve ALL episode profiles (podcast-creator validates all).
        # Remove profiles that fail resolution to prevent validation errors.
        for ep_name in list(episode_profiles_dict.keys()):
            ep_dict = episode_profiles_dict[ep_name]

            # Since migration 20, speaker_config stores a record ID (and is
            # None when the referenced speaker profile no longer exists).
            # Rewrite it back to the speaker name for podcast-creator; drop
            # profiles whose reference doesn't resolve so a single orphaned
            # profile can't fail validation for the whole config. The profile
            # being generated always resolves: its speaker was validated above.
            speaker_ref = ep_dict.get("speaker_config")
            speaker_name = (
                speaker_name_by_id.get(str(speaker_ref)) if speaker_ref else None
            )
            if not speaker_name and ep_name == episode_profile.name:
                speaker_name = speaker_profile.name
            if not speaker_name:
                logger.warning(
                    f"Episode profile '{ep_name}' references a speaker profile "
                    f"that no longer exists ({speaker_ref!r}), removing from "
                    "config to prevent validation errors"
                )
                del episode_profiles_dict[ep_name]
                continue
            ep_dict["speaker_config"] = speaker_name

            try:
                if ep_dict.get("outline_llm"):
                    prov, model, conf = await _resolve_model_config(
                        str(ep_dict["outline_llm"]),
                        max_tokens=ep_dict.get("max_tokens"),
                    )
                    ep_dict["outline_provider"] = prov
                    ep_dict["outline_model"] = model
                    ep_dict["outline_config"] = conf
                if ep_dict.get("transcript_llm"):
                    prov, model, conf = await _resolve_model_config(
                        str(ep_dict["transcript_llm"]),
                        max_tokens=ep_dict.get("max_tokens"),
                    )
                    ep_dict["transcript_provider"] = prov
                    ep_dict["transcript_model"] = model
                    ep_dict["transcript_config"] = conf
            except Exception as e:
                logger.warning(
                    f"Failed to resolve models for episode profile '{ep_name}', "
                    f"removing from config to prevent validation errors: {e}"
                )
                del episode_profiles_dict[ep_name]

        # Resolved TTS configs by model ID: the default model shared by several
        # profiles, and the selected profile's model resolved above, are
        # resolved only once.
        tts_configs = {voice_model_id: (tts_provider, tts_model_name, tts_config)}

        # Resolve TTS for ALL speaker profiles (podcast-creator validates all).
        # Remove profiles that fail resolution to prevent validation errors.
        for sp_name in list(speaker_profiles_dict.keys()):
            sp_dict = speaker_profiles_dict[sp_name]
            # Same rule as the selected profile: its own voice model, else the
            # Default Text-to-Speech Model (#1467). podcast-creator requires
            # tts_provider/tts_model on every profile in the config, so a
            # profile with neither is removed instead of failing every
            # generation (#1450). The selected profile always has one: it was
            # validated above.
            try:
                sp_voice_model = pick_voice_model(
                    sp_name, sp_dict.get("voice_model"), default_tts_model
                )
            except ValueError:
                logger.warning(
                    f"Speaker profile '{sp_name}' has no voice model and no default "
                    "Text-to-Speech model is set, removing from config to prevent "
                    "validation errors"
                )
                del speaker_profiles_dict[sp_name]
                continue

            try:
                if sp_voice_model not in tts_configs:
                    tts_configs[sp_voice_model] = await _resolve_model_config(
                        sp_voice_model
                    )

                prov, model, conf = tts_configs[sp_voice_model]

                sp_dict["tts_provider"] = prov
                sp_dict["tts_model"] = model
                sp_dict["tts_config"] = dict(conf)
            except Exception as e:
                logger.warning(
                    f"Failed to resolve TTS for speaker profile '{sp_name}', "
                    f"removing from config to prevent validation errors: {e}"
                )
                del speaker_profiles_dict[sp_name]
                continue

            # Per-speaker TTS overrides
            for speaker in sp_dict.get("speakers", []):
                if speaker.get("voice_model"):
                    try:
                        prov, model, conf = await _resolve_model_config(
                            str(speaker["voice_model"])
                        )
                        speaker["tts_provider"] = prov
                        speaker["tts_model"] = model
                        speaker["tts_config"] = conf
                    except Exception as e:
                        logger.warning(
                            f"Failed to resolve per-speaker TTS for '{speaker.get('name')}': {e}"
                        )

        # SECURITY NOTE for future work: podcast_creator also supports
        # configure("templates", {...}), which compiles the given string
        # directly as Jinja2 template *source* (Prompter(template_text=...)
        # in podcast_creator/config.py) - the exact SSTI shape already fixed
        # in open_notebook/graphs/transformation.py (GHSA-f35w-wx37-26q7).
        # We don't call it today (confirmed: no code path here sets the
        # "templates" key, so podcast generation always uses the file-based
        # prompts/podcast/*.jinja templates in this repo). If a "custom
        # podcast template" feature is ever added, do NOT wire user/profile
        # text into configure("templates", ...) - render it through a
        # fixed, developer-authored template with the user text passed in
        # as a plain variable instead, matching transformation.py's fix.
        configure("speakers_config", {"profiles": speaker_profiles_dict})
        configure("episode_config", {"profiles": episode_profiles_dict})

        logger.info("Configured podcast-creator with episode and speaker profiles")

        logger.info(f"Generated briefing (length: {len(briefing)} chars)")

        # 7. Create output directory using UUID for filesystem-safe paths
        episode_dir_name, output_dir = build_episode_output_dir()
        output_dir.mkdir(parents=True, exist_ok=True)

        logger.info(f"Created output directory: {output_dir}")

        # 8. Generate podcast using podcast-creator
        logger.info("Starting podcast generation with podcast-creator...")

        if uses_multistream(tts_provider):
            # The whole dialogue in one Gradium session instead of one TTS
            # call per turn (PDR-0XX).
            result = await create_multistream_podcast(
                content=input_data.content,
                briefing=briefing,
                episode_name=episode_dir_name,
                output_dir=str(output_dir),
                speaker_config=speaker_profile.name,
                episode_profile=episode_profile.name,
                tts_model=tts_model_name,
                tts_config=tts_config,
            )
        else:
            result = await create_podcast(
                content=input_data.content,
                briefing=briefing,
                episode_name=episode_dir_name,
                output_dir=str(output_dir),
                speaker_config=speaker_profile.name,
                episode_profile=episode_profile.name,
            )

        # podcast-creator reports audio-combination failures IN-BAND: on
        # ffmpeg/clip errors combine_audio_files() returns an "ERROR: ..."
        # string in final_output_file_path instead of a path. Detect it
        # before path conversion so the real error surfaces (below, after
        # the transcript/outline are persisted) instead of a misleading
        # "outside the podcasts folder" ValueError.
        raw_audio_path = result.get("final_output_file_path") if result else None
        audio_error: Optional[str] = None
        if raw_audio_path is not None and str(raw_audio_path).startswith("ERROR:"):
            audio_error = str(raw_audio_path)
            raw_audio_path = None

        # Store the audio path RELATIVE to PODCASTS_FOLDER (#1030). The
        # validation inside to_relative_audio_path guarantees the DB never
        # holds an absolute or root-escaping value; a violation raises
        # ValueError, which marks the job permanently failed (no retry).
        audio_file_rel = (
            to_relative_audio_path(raw_audio_path) if raw_audio_path else None
        )
        episode.audio_file = audio_file_rel
        episode.transcript = {
            "transcript": full_model_dump(result["transcript"]) if result else None
        }
        episode.outline = full_model_dump(result["outline"]) if result else None
        await episode.save()

        if audio_error:
            # Transcript/outline are saved above; fail the job with the real
            # audio-combination error instead of reporting a silent success
            # for an episode with no playable audio.
            raise RuntimeError(f"Podcast audio generation failed: {audio_error}")

        processing_time = time.time() - start_time
        logger.info(
            f"Successfully generated podcast episode: {episode.id} in {processing_time:.2f}s"
        )

        return PodcastGenerationOutput(
            success=True,
            episode_id=str(episode.id),
            audio_file_path=audio_file_rel,
            transcript={"transcript": full_model_dump(result["transcript"])}
            if result.get("transcript")
            else None,
            outline=full_model_dump(result["outline"])
            if result.get("outline")
            else None,
            processing_time=processing_time,
        )

    except ValueError as e:
        # ValueError is the command layer's "permanent failure, do not retry"
        # signal (retry config uses stop_on=[ValueError]), so the type has to
        # survive - but LangChain's OutputParserException and
        # json.JSONDecodeError are ValueError subclasses too. Every parser
        # failure therefore left through here, past the hint mapper below:
        # the placeholder speaker name and the truncated-JSON cases reached
        # the user with no guidance at all (#1238).
        hint = explain_generation_failure(str(e))
        if not hint:
            raise
        logger.error(f"Podcast generation failed: {e}")
        raise ValueError(f"{e}\n\nNOTE: {hint}") from e

    except Exception as e:
        logger.error(f"Podcast generation failed: {e}")
        logger.exception(e)

        error_msg = str(e)
        hint = explain_generation_failure(error_msg)
        if hint:
            error_msg += f"\n\nNOTE: {hint}"

        raise RuntimeError(error_msg) from e
