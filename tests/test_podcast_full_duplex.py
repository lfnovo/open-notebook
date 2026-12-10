"""
Podcasts voiced by Gradium Full-Duplex TTS (open_notebook/podcasts/full_duplex.py).

A Gradium voice model renders the whole transcript in one session instead of
one TTS call per turn, which brings rules per-turn providers don't have: at
most three speakers and no per-speaker voice models. These tests pin the
rules, where they are enforced (profile save and generation, before any LLM
spend), and that the command routes Gradium profiles to the Full-Duplex TTS path.
"""

import struct
from contextlib import ExitStack
from pathlib import Path
from typing import Any, Dict, List, Optional
from unittest.mock import AsyncMock, Mock, patch

import pytest
from podcast_creator import Dialogue
from podcast_creator.speakers import Speaker

from commands.podcast_commands import PodcastGenerationInput, generate_podcast_command
from open_notebook.exceptions import (
    ConfigurationError,
    DatabaseOperationError,
    InvalidInputError,
    NotFoundError,
)
from open_notebook.podcasts.full_duplex import (
    VoiceModelRef,
    full_duplex_profile_problem,
    render_dialogue,
)
from open_notebook.podcasts.models import EpisodeProfile, SpeakerProfile

GRADIUM = VoiceModelRef("model:gradium", "gradium", "full-duplex-tts")
GRADIUM_ONE_VOICE = VoiceModelRef("model:gradium-default", "gradium", "default")
OPENAI = VoiceModelRef("model:openai", "openai", "tts-1")


def tts_model(provider: str, name: str) -> Mock:
    """A Model record stand-in. (`name` can't go through Mock(): it names
    the mock instead of setting the attribute.)"""
    model = Mock(type="text_to_speech", provider=provider)
    model.name = name
    return model


def speakers(count: int, **extra: Any) -> List[Dict[str, Any]]:
    return [
        {
            "name": f"Host {i}",
            "voice_id": f"voice-{i}",
            "backstory": "b",
            "personality": "p",
            **extra,
        }
        for i in range(count)
    ]


class TestProfileRules:
    @pytest.mark.parametrize(
        "profile_model, count, overrides, problem",
        [
            # Gradium voices two or three speakers, sharing the profile's model.
            (GRADIUM, 3, [], None),
            (GRADIUM, 2, [], None),
            (GRADIUM, 1, [], "at least 2 speakers"),
            (GRADIUM, 2, [GRADIUM], None),
            (GRADIUM, 4, [], "at most 3 speakers"),
            (GRADIUM, 2, [OPENAI], "can't override"),
            # Gradium can't voice one speaker among per-turn voices.
            (OPENAI, 2, [GRADIUM], "not as a per-speaker override"),
            (None, 2, [GRADIUM], "not as a per-speaker override"),
            # Gradium's one-voice model is per-turn like any other provider.
            (GRADIUM_ONE_VOICE, 4, [OPENAI], None),
            (OPENAI, 2, [GRADIUM_ONE_VOICE], None),
            # Other providers are untouched, including four speakers.
            (OPENAI, 4, [OPENAI], None),
            (None, 4, [], None),
        ],
    )
    def test_rules(
        self,
        profile_model: Optional[VoiceModelRef],
        count: int,
        overrides: List[VoiceModelRef],
        problem: Optional[str],
    ):
        result = full_duplex_profile_problem(profile_model, count, overrides)
        if problem is None:
            assert result is None
        else:
            assert result is not None and problem in result


class TestUpdateSpeakerProfile:
    """PUT validates what will be stored: an omitted voice_model keeps the
    stored one."""

    @staticmethod
    async def update(stored_voice_model: str, model_get: AsyncMock, speaker_count):
        """PUT a profile without voice_model; returns the save mock."""
        from api.routers.speaker_profiles import (
            SpeakerProfileCreate,
            update_speaker_profile,
        )

        stored = SpeakerProfile(
            id="speaker_profile:sp1",
            name="Hosts",
            voice_model=stored_voice_model,
            speakers=speakers(2),
        )
        save = AsyncMock()
        with (
            patch.object(SpeakerProfile, "get", new=AsyncMock(return_value=stored)),
            patch.object(SpeakerProfile, "save", new=save),
            patch("api.routers.speaker_profiles.Model.get", new=model_get),
            patch(
                "api.routers.speaker_profiles._speaker_profile_named",
                new=AsyncMock(return_value=False),
            ),
        ):
            await update_speaker_profile(
                "speaker_profile:sp1",
                SpeakerProfileCreate(name="Hosts", speakers=speakers(speaker_count)),
            )
        return save

    @pytest.mark.asyncio
    async def test_omitted_voice_model_is_checked_against_stored_one(self):
        """The stored Gradium model still applies, so a fourth speaker is
        refused rather than slipping past validation."""
        gradium = AsyncMock(return_value=tts_model("gradium", "full-duplex-tts"))
        with pytest.raises(InvalidInputError, match="at most 3 speakers"):
            await self.update("model:gradium", gradium, speaker_count=4)

    @pytest.mark.asyncio
    async def test_deleted_stored_model_does_not_fail_the_update(self):
        """An update that doesn't mention voice_model must not 404 because the
        stored model was deleted since; generation handles that case."""
        gone = AsyncMock(side_effect=NotFoundError("gone"))
        save = await self.update("model:gone", gone, speaker_count=2)
        save.assert_awaited_once()


class TestSaveTimeValidation:
    """Saving a speaker profile Gradium can't voice is a 400, not a failed
    episode later."""

    @staticmethod
    async def validate(voice_model, speaker_list):
        from api.routers.speaker_profiles import _validate_voice_models

        models = {
            "model:gradium": tts_model("gradium", "full-duplex-tts"),
            "model:openai": tts_model("openai", "tts-1"),
        }
        with patch(
            "api.routers.speaker_profiles.Model.get",
            new=AsyncMock(side_effect=lambda model_id: models[model_id]),
        ):
            await _validate_voice_models(voice_model, speaker_list)

    @pytest.mark.asyncio
    async def test_four_speakers_on_gradium_rejected(self):
        with pytest.raises(InvalidInputError, match="at most 3 speakers"):
            await self.validate("model:gradium", speakers(4))

    @pytest.mark.asyncio
    async def test_gradium_as_per_speaker_override_rejected(self):
        with pytest.raises(InvalidInputError, match="per-speaker override"):
            await self.validate(
                "model:openai", speakers(2, voice_model="model:gradium")
            )

    @pytest.mark.asyncio
    async def test_valid_gradium_profile_accepted(self):
        await self.validate("model:gradium", speakers(3))


def silent_wav(seconds: float = 0.2, rate: int = 48000) -> bytes:
    pcm = b"\x00\x00" * int(rate * seconds)
    header = b"RIFF" + struct.pack("<I", 36 + len(pcm)) + b"WAVE"
    header += b"fmt " + struct.pack("<IHHIIHH", 16, 1, 1, rate, rate * 2, 2, 16)
    return header + b"data" + struct.pack("<I", len(pcm)) + pcm


def fake_gradium(side_effect: Any = None):
    """Patch Esperanto's Gradium TTS: the factory returns a real
    GradiumTextToSpeechModel whose multi-speaker call is a mock (returning
    0.2 s of WAV, or raising `side_effect`). Also skips the DNS re-check.
    Yields (factory mock, multi-speaker mock)."""
    from esperanto.common_types.tts import AudioResponse
    from esperanto.providers.tts.gradium import GradiumTextToSpeechModel

    model = GradiumTextToSpeechModel(api_key="k")
    multi = AsyncMock(
        side_effect=side_effect,
        return_value=AudioResponse(
            audio_data=silent_wav(),
            content_type="audio/wav",
            duration=0.2,
            metadata={"request_id": "req-1", "silent_speakers": []},
        ),
    )
    model.agenerate_multi_speaker_speech = multi  # type: ignore[method-assign]
    factory = Mock(return_value=model)
    stack = ExitStack()
    stack.enter_context(
        patch(
            "open_notebook.podcasts.full_duplex.AIFactory.create_text_to_speech",
            factory,
        )
    )
    stack.enter_context(patch("open_notebook.ai.gradium.validate_url", AsyncMock()))
    return stack, factory, multi


TRANSCRIPT = [
    Dialogue(speaker="Host 1", dialogue="Hi."),
    Dialogue(speaker="Host 0", dialogue="Hello."),
    Dialogue(speaker="Host 1", dialogue="Bye."),
]


class TestRenderDialogue:
    @pytest.mark.asyncio
    async def test_transcript_becomes_one_session_and_an_mp3(self, tmp_path: Path):
        """The whole transcript goes to Esperanto in one multi-speaker call:
        speakers labelled in profile order (S0 is the profile's first
        speaker, whatever its name), voices in the same order, the
        credential's key and normalized base URL. The result is a playable
        MP3 with no intermediate WAV left behind."""
        mp3_path = tmp_path / "audio" / "episode.mp3"
        stack, factory, multi = fake_gradium()
        with stack:
            out = await render_dialogue(
                TRANSCRIPT,
                [Speaker(**s) for s in speakers(2)],
                mp3_path,
                model_name="full-duplex-tts",
                tts_config={"api_key": "k", "base_url": "https://eu.api.gradium.ai"},
            )

        assert out == mp3_path
        factory.assert_called_once_with(
            "gradium",
            "full-duplex-tts",
            config={"api_key": "k", "base_url": "https://eu.api.gradium.ai/api"},
        )
        multi.assert_awaited_once()
        assert multi.await_args is not None
        text, configs = multi.await_args.args
        assert text == "S1: Hi.\nS0: Hello.\nS1: Bye."
        assert configs == [
            {"speaker": "S0", "voice": "voice-0"},
            {"speaker": "S1", "voice": "voice-1"},
        ]
        assert multi.await_args.kwargs == {"model_name": "full-duplex-tts"}
        data = mp3_path.read_bytes()
        assert data[:3] == b"ID3" or data[0] == 0xFF  # ID3 tag or MPEG frame sync
        assert sorted(p.name for p in mp3_path.parent.iterdir()) == ["episode.mp3"]

    @pytest.mark.asyncio
    async def test_speaker_names_with_colons_are_safe(self, tmp_path: Path):
        """Lines are 'Speaker: text'; a name containing ':' must not shift the
        split, hence neutral labels instead of names."""
        stack, _, multi = fake_gradium()
        odd = [{**s, "name": f"Dr. {i}: The Host"} for i, s in enumerate(speakers(2))]
        with stack:
            await render_dialogue(
                [Dialogue(speaker="Dr. 1: The Host", dialogue="Ratio 3:1 [laughs]")],
                [Speaker(**s) for s in odd],
                tmp_path / "e.mp3",
                model_name="full-duplex-tts",
                tts_config={"api_key": "k"},
            )
        assert multi.await_args is not None
        assert multi.await_args.args[0] == "S1: Ratio 3:1 (laughs)"

    @pytest.mark.asyncio
    async def test_missing_api_key_is_a_configuration_error(
        self, tmp_path: Path, monkeypatch
    ):
        monkeypatch.delenv("GRADIUM_API_KEY", raising=False)
        no_credentials = patch(
            "open_notebook.ai.gradium.Credential.get_by_provider",
            new=AsyncMock(return_value=[]),
        )
        with no_credentials, pytest.raises(ConfigurationError, match="GRADIUM_API_KEY"):
            await render_dialogue(
                TRANSCRIPT,
                [Speaker(**s) for s in speakers(2)],
                tmp_path / "episode.mp3",
                model_name="full-duplex-tts",
                tts_config={},
            )


async def generate(
    tmp_path: Path,
    speaker_list: List[Dict[str, Any]],
    *,
    voice_model: Optional[str] = "model:gradium",
    default_tts: Optional[str] = None,
    gradium_config: Optional[Dict[str, Any]] = None,
    model_get: Optional[AsyncMock] = None,
):
    """Run generate_podcast_command with every external call mocked.

    `model:gradium` resolves to Gradium (with `gradium_config`, default a
    credential holding a key), any other model to OpenAI. Returns the result
    and the Full-Duplex TTS / per-turn generation mocks."""
    speaker_profile = SpeakerProfile(
        id="speaker_profile:sp1",
        name="Hosts",
        voice_model=voice_model,
        speakers=speaker_list,
    )
    config = {"api_key": "k"} if gradium_config is None else gradium_config
    episode_profile = EpisodeProfile(
        id="episode_profile:ep1",
        name="Episode",
        speaker_config="speaker_profile:sp1",
        outline_llm="model:llm",
        transcript_llm="model:llm",
        default_briefing="brief",
        num_segments=3,
    )

    async def resolve(model_id, **kwargs):
        if model_id == "model:gradium":
            return ("gradium", "full-duplex-tts", config)
        return ("openai", "gpt", {})

    async def repo_query(query, *args, **kwargs):
        if "episode_profile" in query:
            return [{"id": "episode_profile:ep1", **episode_profile.model_dump()}]
        return [{"id": "speaker_profile:sp1", **speaker_profile.model_dump()}]

    audio = tmp_path / "ep-dir" / "audio" / "ep-dir.mp3"
    outputs = {"final_output_file_path": audio, "transcript": [], "outline": None}
    full_duplex = AsyncMock(return_value=outputs)
    per_turn = AsyncMock(return_value=outputs)
    resolve_mock = AsyncMock(side_effect=resolve)

    with (
        patch(
            "open_notebook.ai.models.DefaultModels.get_instance",
            new=AsyncMock(return_value=Mock(default_text_to_speech_model=default_tts)),
        ),
        patch.object(
            EpisodeProfile, "get_by_name", new=AsyncMock(return_value=episode_profile)
        ),
        patch.object(
            SpeakerProfile, "resolve", new=AsyncMock(return_value=speaker_profile)
        ),
        patch(
            "commands.podcast_commands.Model.get",
            new=model_get
            or AsyncMock(
                side_effect=lambda model_id: tts_model("gradium", "full-duplex-tts")
                if model_id == "model:gradium"
                else tts_model("openai", "tts-1")
            ),
        ),
        patch("open_notebook.podcasts.models._resolve_model_config", new=resolve_mock),
        patch("commands.podcast_commands._resolve_model_config", new=resolve_mock),
        patch("commands.podcast_commands.repo_query", new=repo_query),
        patch("commands.podcast_commands.configure"),
        patch("commands.podcast_commands.create_full_duplex_podcast", new=full_duplex),
        patch("commands.podcast_commands.create_podcast", new=per_turn),
        patch("open_notebook.podcasts.audio_paths.PODCASTS_FOLDER", str(tmp_path)),
        patch(
            "commands.podcast_commands.build_episode_output_dir",
            new=lambda *args: ("ep-dir", tmp_path / "ep-dir"),
        ),
        patch("open_notebook.podcasts.models.PodcastEpisode.save", new=AsyncMock()),
    ):
        result = await generate_podcast_command(
            PodcastGenerationInput(
                episode_profile="Episode", episode_name="Ep 1", content="content"
            )
        )
    return result, full_duplex, per_turn


class TestCommandRouting:
    @pytest.mark.asyncio
    async def test_gradium_profile_uses_the_full_duplex_path(self, tmp_path: Path):
        """A Gradium voice model takes the one-session path, with the voice
        model's name and credential config; the per-turn path is not used."""
        result, full_duplex, per_turn = await generate(tmp_path, speakers(2))

        assert result.success is True
        assert result.audio_file_path == "ep-dir/audio/ep-dir.mp3"
        per_turn.assert_not_awaited()
        assert full_duplex.await_args is not None
        kwargs = full_duplex.await_args.kwargs
        assert kwargs["tts_model"] == "full-duplex-tts"
        assert kwargs["tts_config"] == {"api_key": "k"}
        assert kwargs["speaker_config"] == "Hosts"
        assert kwargs["episode_profile"] == "Episode"

    @pytest.mark.asyncio
    async def test_gradium_default_model_uses_the_full_duplex_path(
        self, tmp_path: Path
    ):
        """A profile without a voice model of its own, with Gradium as the
        default text-to-speech model, is voiced by Full-Duplex TTS too."""
        result, full_duplex, per_turn = await generate(
            tmp_path, speakers(2), voice_model=None, default_tts="model:gradium"
        )
        assert result.success is True
        full_duplex.assert_awaited_once()
        per_turn.assert_not_awaited()

    @pytest.mark.asyncio
    @pytest.mark.parametrize(
        "speaker_list, voice_model, default_tts, gradium_config, error",
        [
            # A fourth speaker, on the profile's own Gradium model...
            (speakers(4), "model:gradium", None, None, "at most 3 speakers"),
            # ...or through the default model, which save-time checks can't see.
            (speakers(4), None, "model:gradium", None, "at most 3 speakers"),
            # A per-speaker model on a Gradium profile.
            (
                speakers(2, voice_model="model:openai"),
                "model:gradium",
                None,
                None,
                "can't override",
            ),
        ],
    )
    async def test_unvoiceable_profile_fails_before_generation(
        self,
        tmp_path: Path,
        speaker_list,
        voice_model,
        default_tts,
        gradium_config,
        error,
    ):
        """An episode Gradium can't voice fails before the outline and
        transcript LLM calls are paid for."""
        with pytest.raises(Exception, match=error):
            await generate(
                tmp_path,
                speaker_list,
                voice_model=voice_model,
                default_tts=default_tts,
                gradium_config=gradium_config,
            )


class FakeLLM:
    """AIFactory.create_language stand-in: records each model it builds and
    answers outline prompts with an outline and transcript prompts with a
    two-line dialogue."""

    OUTLINE = (
        '{"segments": ['
        + ", ".join(
            f'{{"name": "S{i}", "description": "d", "size": "short"}}' for i in range(3)
        )
        + "]}"
    )
    TRANSCRIPT = (
        '{"transcript": [{"speaker": "Host 0", "dialogue": "Notebook secret one."},'
        ' {"speaker": "Host 1", "dialogue": "Notebook secret two."}]}'
    )

    def __init__(self) -> None:
        self.created: List[tuple] = []

    def create_language(self, provider, model_name, config=None):
        self.created.append((provider, model_name, config))
        answer = self.OUTLINE if model_name == "outline-model" else self.TRANSCRIPT
        chat = Mock()
        chat.ainvoke = AsyncMock(return_value=Mock(content=answer))
        return Mock(to_langchain=Mock(return_value=chat))


@pytest.fixture
def podcast_creator_config():
    """Restore podcast-creator's process-wide configuration after the test."""
    from podcast_creator.config import ConfigurationManager

    manager = ConfigurationManager()
    saved = dict(manager._config)
    yield
    manager._config = saved


class TestCreateFullDuplexPodcast:
    @staticmethod
    async def run(output_dir: Path, render: Optional[AsyncMock] = None) -> tuple:
        """Configure podcast-creator, run create_full_duplex_podcast with a
        fake LLM and `render` as the audio step. Returns (result, llm)."""
        from podcast_creator import configure

        from open_notebook.podcasts.full_duplex import create_full_duplex_podcast

        configure(
            "speakers_config",
            {
                "profiles": {
                    "Hosts": {
                        "tts_provider": "gradium",
                        "tts_model": "full-duplex-tts",
                        "speakers": speakers(2),
                    }
                }
            },
        )
        configure(
            "episode_config",
            {
                "profiles": {
                    "Episode": {
                        "speaker_config": "Hosts",
                        "outline_provider": "openai",
                        "outline_model": "outline-model",
                        "outline_config": {"max_tokens": 1000},
                        "transcript_provider": "anthropic",
                        "transcript_model": "transcript-model",
                        "default_briefing": "brief",
                        "num_segments": 3,
                    }
                }
            },
        )
        llm = FakeLLM()
        with (
            patch("podcast_creator.nodes.AIFactory", new=llm),
            ExitStack() as fakes,
        ):
            if render is not None:
                fakes.enter_context(
                    patch("open_notebook.podcasts.full_duplex.render_dialogue", render)
                )
            result = await create_full_duplex_podcast(
                content="content",
                briefing="brief",
                episode_name="ep",
                output_dir=str(output_dir),
                speaker_config="Hosts",
                episode_profile="Episode",
                tts_model="full-duplex-tts",
                tts_config={"api_key": "k"},
            )
        return result, llm

    @pytest.mark.asyncio
    async def test_runs_podcast_creator_steps_then_one_session(
        self, tmp_path: Path, podcast_creator_config
    ):
        """The Full-Duplex TTS path reuses podcast-creator's outline and
        transcript steps (with the episode profile's models and configs) and
        voices the full transcript once. Runs the real podcast-creator nodes,
        so an upgrade that changes what they expect fails here."""
        render = AsyncMock(side_effect=lambda transcript, spk, path, **kw: path)
        result, llm = await self.run(tmp_path, render)

        providers = [(p, m) for p, m, _ in llm.created]
        assert providers[0] == ("openai", "outline-model")
        assert set(providers[1:]) == {("anthropic", "transcript-model")}
        assert llm.created[0][2]["max_tokens"] == 1000

        # Three segments of two lines each, voiced in a single call.
        render.assert_awaited_once()
        assert render.await_args is not None
        transcript, spk, path = render.await_args.args
        assert [t.speaker for t in transcript] == ["Host 0", "Host 1"] * 3
        assert [s.voice_id for s in spk] == ["voice-0", "voice-1"]
        assert path == tmp_path / "audio" / "ep.mp3"
        assert render.await_args.kwargs == {
            "model_name": "full-duplex-tts",
            "tts_config": {"api_key": "k"},
        }
        assert result["final_output_file_path"] == path
        assert (tmp_path / "outline.json").exists()
        assert (tmp_path / "transcript.json").exists()

    @pytest.mark.asyncio
    async def test_failed_session_keeps_the_transcript(
        self, tmp_path: Path, podcast_creator_config
    ):
        """A voicing failure comes after the LLM work: it is reported in-band
        ("ERROR: ...", podcast-creator's convention) with the outline and
        transcript, so the command saves them before failing the episode."""
        render = AsyncMock(
            side_effect=RuntimeError("Gradium API error: session too long")
        )
        result, _ = await self.run(tmp_path, render)

        assert result["final_output_file_path"] == (
            "ERROR: Gradium API error: session too long"
        )
        assert len(result["transcript"]) == 6
        assert result["outline"] is not None

    @pytest.mark.asyncio
    @pytest.mark.parametrize(
        "error", [RuntimeError("Gradium API error: busy"), TypeError("a bug")]
    )
    async def test_failed_session_keeps_transcript_out_of_logs(
        self, tmp_path: Path, podcast_creator_config, error
    ):
        """The worker logs with Loguru's diagnose on, which prints the values
        of variables in a logged traceback, and the client's frames hold the
        dialogue. Neither an expected nor an unexpected failure may put
        notebook-derived dialogue (or any frame variable) in the logs."""
        from loguru import logger

        async def failing_client(text, speaker_configs, **kwargs):
            raise type(error)(str(error) + text[:0])  # the dialogue is a local here

        records: List[str] = []
        sink = logger.add(records.append, diagnose=True, backtrace=True)
        try:
            stack, _, _ = fake_gradium(side_effect=failing_client)
            with stack:
                result, _ = await self.run(tmp_path)
        finally:
            logger.remove(sink)

        assert str(result["final_output_file_path"]).startswith("ERROR:")
        logged = "".join(records)
        assert "audio failed" in logged
        assert "Notebook secret" not in logged
        assert "└" not in logged  # Loguru's frame-variable annotations


class TestPreflightDatabaseErrors:
    @pytest.mark.asyncio
    async def test_database_error_on_an_override_fails_before_generation(
        self, tmp_path: Path
    ):
        """Only a deleted override is skipped; a failed read must not let an
        unchecked override through to the paid steps."""
        with pytest.raises(Exception, match="db down"):
            await generate(
                tmp_path,
                speakers(2, voice_model="model:openai"),
                model_get=AsyncMock(side_effect=DatabaseOperationError("db down")),
            )
