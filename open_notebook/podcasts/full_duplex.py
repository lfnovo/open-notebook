"""
Podcast generation through Gradium Full-Duplex TTS.

podcast-creator voices a transcript one turn at a time, one TTS call per turn,
then concatenates the clips. Full-Duplex TTS renders the whole conversation in a
single session so the speakers hear each other (timing, overlap, reactions),
which per-turn calls cannot give. This module keeps podcast-creator's outline
and transcript steps, then voices the transcript with Esperanto's
multi-speaker speech in one call instead of podcast-creator's per-turn audio.
See PDR-0XX and ADR-0XX.
"""

import asyncio
import json
import os
import traceback
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple, Union, cast

from esperanto import AIFactory
from esperanto.providers.tts.gradium import GradiumTextToSpeechModel
from imageio_ffmpeg import get_ffmpeg_exe  # type: ignore[import-untyped]
from loguru import logger
from podcast_creator import (
    Dialogue,
    PodcastState,
    load_episode_config,
    load_speaker_config,
    resolve_language_name,
)
from podcast_creator.nodes import generate_outline_node, generate_transcript_node
from podcast_creator.speakers import Speaker

from open_notebook.ai.gradium import (
    MAX_SPEAKERS,
    MIN_SPEAKERS,
    PROVIDER_NAME,
    is_full_duplex,
    resolve_gradium_config,
    sanitize_text,
)
from open_notebook.exceptions import ConfigurationError


@dataclass(frozen=True)
class VoiceModelRef:
    """A voice model as far as Full-Duplex TTS rules care."""

    model_id: str
    provider: str
    name: str

    @property
    def full_duplex(self) -> bool:
        return is_full_duplex(self.provider, self.name)


def full_duplex_profile_problem(
    profile_model: Optional[VoiceModelRef],
    speaker_count: int,
    speaker_overrides: Sequence[VoiceModelRef],
) -> Optional[str]:
    """Why a speaker profile can't be voiced as configured, or None.

    One Full-Duplex TTS session voices every speaker, so it can't be combined
    with per-speaker voice models, and it serves MIN_SPEAKERS to MAX_SPEAKERS
    voices.
    `profile_model` is None when the profile has no voice model of its own
    (the default text-to-speech model then applies, known only at generation).
    """
    if profile_model is not None and profile_model.full_duplex:
        if speaker_count > MAX_SPEAKERS:
            return (
                f"Gradium Full-Duplex TTS voices at most {MAX_SPEAKERS} speakers; "
                f"this speaker profile has {speaker_count}. Remove a speaker or "
                "pick another voice model."
            )
        if speaker_count < MIN_SPEAKERS:
            return (
                f"Gradium Full-Duplex TTS voices a conversation of at least "
                f"{MIN_SPEAKERS} speakers; this speaker profile has "
                f"{speaker_count}. Add a speaker, or use Gradium's one-voice "
                "'default' model."
            )
        if any(o.model_id != profile_model.model_id for o in speaker_overrides):
            return (
                "Gradium Full-Duplex TTS voices the whole conversation in one "
                "session, so speakers can't override the profile's voice model. "
                "Clear the per-speaker voice models."
            )
        return None
    if any(o.full_duplex for o in speaker_overrides):
        return (
            "Gradium Full-Duplex TTS voices the whole conversation in one session. "
            "Select it as the speaker profile's voice model, not as a "
            "per-speaker override."
        )
    return None


def _dialogue(
    transcript: Sequence[Dialogue], speakers: Sequence[Speaker]
) -> Tuple[str, List[Dict[str, str]]]:
    """The transcript as Esperanto multi-speaker input.

    Speakers get neutral labels (S0, S1, ...) in profile order rather than
    their names, which may contain the ':' separator.
    """
    label = {speaker.name: f"S{i}" for i, speaker in enumerate(speakers)}
    lines = []
    for turn in transcript:
        if turn.speaker not in label:
            # podcast-creator's transcript parser already rejects these.
            raise ValueError(f"Invalid speaker name in transcript: {turn.speaker!r}")
        text = sanitize_text(turn.dialogue)
        if text:
            lines.append(f"{label[turn.speaker]}: {text}")
    configs = [
        {"speaker": f"S{i}", "voice": speaker.voice_id}
        for i, speaker in enumerate(speakers)
    ]
    return "\n".join(lines), configs


async def _encode_mp3(source: Path, mp3_path: Path) -> None:
    """Encode audio to MP3 (same encoder settings as podcast-creator)."""
    temp_path = mp3_path.with_name(f".{mp3_path.name}.{uuid.uuid4().hex}.tmp")
    process = await asyncio.create_subprocess_exec(
        get_ffmpeg_exe(),
        "-hide_banner",
        "-nostdin",
        "-y",
        "-i",
        str(source),
        "-c:a",
        "libmp3lame",
        "-b:a",
        "128k",
        "-f",
        "mp3",
        str(temp_path),
        stdin=asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.DEVNULL,
        stderr=asyncio.subprocess.PIPE,
    )
    try:
        _, stderr = await process.communicate()
    except asyncio.CancelledError:
        if process.returncode is None:
            process.kill()
            await process.wait()
        temp_path.unlink(missing_ok=True)
        raise
    if process.returncode != 0:
        temp_path.unlink(missing_ok=True)
        tail = "\n".join(stderr.decode(errors="replace").strip().splitlines()[-20:])
        raise RuntimeError(f"ffmpeg failed to encode the episode audio:\n{tail}")
    os.replace(temp_path, mp3_path)


async def render_dialogue(
    transcript: Sequence[Dialogue],
    speakers: Sequence[Speaker],
    mp3_path: Path,
    *,
    model_name: str,
    tts_config: Dict[str, Any],
) -> Path:
    """Voice a transcript in one Full-Duplex TTS session and write it as MP3."""
    config = await resolve_gradium_config(tts_config)
    text, speaker_configs = _dialogue(transcript, speakers)
    if not text:
        raise ValueError("The transcript has no text to voice")

    model = AIFactory.create_text_to_speech(PROVIDER_NAME, model_name, config=config)
    if not isinstance(model, GradiumTextToSpeechModel):
        raise ConfigurationError("Esperanto did not return a Gradium TTS model")
    response = await model.agenerate_multi_speaker_speech(
        text, speaker_configs, model_name=model_name
    )

    metadata = response.metadata or {}
    if metadata.get("silent_speakers"):
        logger.warning(
            f"Gradium returned no words for speaker(s) {metadata['silent_speakers']} "
            f"(request_id={metadata.get('request_id')})"
        )

    mp3_path.parent.mkdir(parents=True, exist_ok=True)
    wav_path = mp3_path.with_name(f".{mp3_path.stem}.{uuid.uuid4().hex}.wav")
    try:
        wav_path.write_bytes(response.audio_data)
        await _encode_mp3(wav_path, mp3_path)
    finally:
        wav_path.unlink(missing_ok=True)

    logger.info(
        f"Gradium Full-Duplex TTS rendered {len(text.splitlines())} turns "
        f"({response.duration or 0:.1f}s, request_id={metadata.get('request_id')}) "
        f"to {mp3_path}"
    )
    return mp3_path


async def create_full_duplex_podcast(
    *,
    content: Union[str, List[str]],
    briefing: str,
    episode_name: str,
    output_dir: str,
    speaker_config: str,
    episode_profile: str,
    tts_model: str,
    tts_config: Dict[str, Any],
) -> Dict[str, Any]:
    """podcast-creator's create_podcast, with the audio voiced by Full-Duplex TTS.

    Requires podcast-creator to be configured (``configure("speakers_config",
    ...)`` and ``configure("episode_config", ...)``) exactly as for
    create_podcast; returns the same keys the command reads from it.
    """
    episode = load_episode_config(episode_profile)
    speaker_profile = load_speaker_config(speaker_config)
    output_path = Path(output_dir)
    output_path.mkdir(parents=True, exist_ok=True)

    state = cast(
        Dict[str, Any],
        PodcastState(
            content=content,
            briefing=briefing,
            num_segments=episode.num_segments,
            language=resolve_language_name(episode.language)
            if episode.language
            else None,
            outline=None,
            transcript=[],
            audio_clips=[],
            final_output_file_path=None,
            output_dir=output_path,
            episode_name=episode_name,
            speaker_profile=speaker_profile,
            json_mode_models=[],
        ),
    )
    config = {
        "configurable": {
            "outline_provider": episode.outline_provider,
            "outline_model": episode.outline_model,
            "outline_config": episode.outline_config,
            "transcript_provider": episode.transcript_provider,
            "transcript_model": episode.transcript_model,
            "transcript_config": episode.transcript_config,
        }
    }

    state.update(await generate_outline_node(cast(PodcastState, state), config))
    state.update(await generate_transcript_node(cast(PodcastState, state), config))

    outline = state["outline"]
    transcript: List[Dialogue] = state["transcript"]
    if outline is not None:
        (output_path / "outline.json").write_text(outline.model_dump_json())
    (output_path / "transcript.json").write_text(
        json.dumps([turn.model_dump() for turn in transcript], indent=2)
    )

    final_path: Union[Path, str]
    try:
        final_path = await render_dialogue(
            transcript,
            speaker_profile.speakers,
            output_path / "audio" / f"{episode_name}.mp3",
            model_name=tts_model,
            tts_config=tts_config,
        )
    except Exception as e:
        # Report it in-band, like podcast-creator's audio step: the command
        # then saves the outline and transcript before failing the job, so
        # the LLM work is kept.
        if isinstance(e, (RuntimeError, ConfigurationError, ValueError)):
            # Self-describing: Gradium errors carry the request id, ffmpeg
            # errors their output.
            logger.error(f"Gradium Full-Duplex TTS audio failed: {e}")
        else:
            # Unexpected: keep the stack, but as a plain traceback. Loguru's
            # exception logging prints frame variables, which here hold the
            # transcript.
            trace = "".join(traceback.format_exception(e))
            logger.error(f"Gradium Full-Duplex TTS audio failed:\n{trace}")
        final_path = f"ERROR: {e}"
    return {
        "outline": outline,
        "transcript": transcript,
        "final_output_file_path": final_path,
        "output_dir": output_path,
    }
