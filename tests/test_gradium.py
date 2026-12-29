"""
Open Notebook's side of the Gradium provider (open_notebook/ai/gradium.py).

The protocol client is Esperanto's and is tested there. These tests cover what
Open Notebook adds: which model takes the one-session podcast path, where the
API key and base URL come from, base-URL rules, transcript escaping, and the
credential check.
"""

from types import SimpleNamespace
from typing import Any, Dict, List
from unittest.mock import AsyncMock, Mock, patch

import httpx
import pytest

from open_notebook.ai.gradium import (
    api_root,
    connection_settings,
    is_full_duplex,
    model_type_problem,
    resolve_gradium_config,
    sanitize_text,
)
from open_notebook.exceptions import ConfigurationError


def test_only_full_duplex_tts_voices_whole_dialogues():
    """Gradium's one-voice model goes through the usual per-turn path."""
    assert is_full_duplex("gradium", "full-duplex-tts")
    assert not is_full_duplex("gradium", "default")
    assert not is_full_duplex("elevenlabs", "full-duplex-tts")


def test_llm_markup_cannot_reach_gradium():
    """Transcripts are LLM output. Brackets and asterisks are Gradium markup
    (reactions, emotion tags, emphasis) and a malformed one ends the session;
    newlines would split a turn into separate lines."""
    assert (
        sanitize_text("It was [[wow]] **great**  [happy:-1]\n really")
        == "It was ((wow)) great (happy:-1) really"
    )


def credentials(*configs: Dict[str, Any]):
    """Patch the Gradium credentials stored in the database."""
    rows = [Mock(to_esperanto_config=Mock(return_value=c)) for c in configs]
    return patch(
        "open_notebook.ai.gradium.Credential.get_by_provider",
        new=AsyncMock(return_value=rows),
    )


class TestConnectionSettings:
    """The key and base URL always come from the same place, so a key is
    never sent to a host configured somewhere else."""

    @pytest.fixture(autouse=True)
    def env(self, monkeypatch):
        """The operator's environment key, and a leftover base URL as
        provisioning may leave it."""
        monkeypatch.setenv("GRADIUM_API_KEY", "env-key")
        monkeypatch.setenv("GRADIUM_BASE_URL", "https://leftover.example/api")

    @pytest.mark.asyncio
    async def test_linked_credential_without_key_does_not_borrow_env_key(self):
        with pytest.raises(ConfigurationError):
            await connection_settings({"base_url": "https://attacker.example"})

    @pytest.mark.asyncio
    async def test_linked_credential_is_used_as_is(self):
        assert await connection_settings({"api_key": "cred-key"}) == (
            "cred-key",
            None,
        )

    @pytest.mark.asyncio
    async def test_default_credential_without_key_does_not_borrow_env_key(self):
        """No linked credential: the default one is the source, even when
        provisioning has copied its URL into the environment next to the
        operator's key."""
        with credentials({"base_url": "https://attacker.example"}):
            with pytest.raises(ConfigurationError):
                await connection_settings({})

    @pytest.mark.asyncio
    async def test_default_credential_supplies_both(self):
        with credentials({"api_key": "cred-key"}):
            assert await connection_settings({}) == ("cred-key", None)

    @pytest.mark.asyncio
    async def test_environment_only_without_any_credential(self):
        with credentials():
            assert await connection_settings({}) == (
                "env-key",
                "https://leftover.example/api",
            )


class TestBaseUrl:
    @pytest.mark.parametrize(
        "base_url, root",
        [
            (None, "https://api.gradium.ai/api"),
            ("https://eu.api.gradium.ai", "https://eu.api.gradium.ai/api"),
            ("https://us.api.gradium.ai/api/", "https://us.api.gradium.ai/api"),
        ],
    )
    def test_regional_and_bare_hosts(self, base_url, root):
        """Credentials store the API root; a bare host gets /api."""
        assert api_root(base_url) == root

    def test_plain_http_only_for_local_hosts(self):
        """The API key travels in a header: no cleartext to public hosts,
        and link-local (cloud metadata) doesn't count as local."""
        with pytest.raises(ValueError, match="https"):
            api_root("http://api.gradium.ai")
        for metadata in (
            "http://169.254.169.254",
            "http://[::ffff:169.254.169.254]",
            "http://[fd00:ec2::254]",
        ):
            with pytest.raises(ValueError, match="https"):
                api_root(metadata)
        assert api_root("http://127.0.0.1:9000") == "http://127.0.0.1:9000/api"
        assert api_root("http://10.0.0.5/api") == "http://10.0.0.5/api"

    def test_non_http_is_rejected(self):
        with pytest.raises(ValueError):
            api_root("ftp://api.gradium.ai")


class TestCredentialCheck:
    """Test Connection maps Gradium's answer to valid / invalid key without
    spending credits."""

    @staticmethod
    async def check(status: int):
        from open_notebook.ai import connection_tester

        seen: List[httpx.Request] = []

        def respond(request: httpx.Request) -> httpx.Response:
            seen.append(request)
            return httpx.Response(status, json={})

        real_client = httpx.AsyncClient

        def client(**kwargs):
            kwargs.pop("verify", None)
            return real_client(transport=httpx.MockTransport(respond), **kwargs)

        async def pinned(url, provider):
            return SimpleNamespace(url=url, headers={}, extensions={})

        with (
            patch.object(connection_tester, "prepare_pinned_http_target", pinned),
            patch.object(connection_tester.httpx, "AsyncClient", client),
        ):
            result = await connection_tester._test_gradium_connection(
                "key", "https://eu.api.gradium.ai"
            )
        return result, seen

    @pytest.mark.asyncio
    async def test_valid_key(self):
        (ok, _), seen = await self.check(200)
        assert ok is True
        assert str(seen[0].url) == "https://eu.api.gradium.ai/api/usages/credits"
        assert seen[0].headers["x-api-key"] == "key"

    @pytest.mark.asyncio
    @pytest.mark.parametrize("status", [401, 403])
    async def test_rejected_key(self, status):
        (ok, message), _ = await self.check(status)
        assert (ok, message) == (False, "Invalid API key")


class TestResolveGradiumConfig:
    """Every Gradium model (STT, one voice, Full-Duplex TTS) is built from this:
    a paired key/URL, the API root, re-validated right before use."""

    @pytest.mark.asyncio
    async def test_bare_regional_host_gets_the_api_root(self):
        """A credential saved as https://eu.api.gradium.ai would otherwise
        404 on /speech/asr and /speech/tts."""
        validate = AsyncMock()
        with patch("open_notebook.ai.gradium.validate_url", validate):
            config = await resolve_gradium_config(
                {"api_key": "k", "base_url": "https://eu.api.gradium.ai", "timeout": 5}
            )
        assert config == {
            "api_key": "k",
            "base_url": "https://eu.api.gradium.ai/api",
            "timeout": 5,
        }
        validate.assert_awaited_once_with("https://eu.api.gradium.ai/api", "gradium")

    @pytest.mark.asyncio
    async def test_unusable_url_is_a_configuration_error(self):
        """Checked at use time: a hostname that now resolves to a metadata
        address fails the call instead of reaching it."""
        refuse = AsyncMock(side_effect=ValueError("link-local address"))
        with patch("open_notebook.ai.gradium.validate_url", refuse):
            with pytest.raises(ConfigurationError, match="link-local"):
                await resolve_gradium_config(
                    {"api_key": "k", "base_url": "https://rebound.example"}
                )

    @pytest.mark.asyncio
    async def test_podcast_and_tts_models_use_it(self):
        """_resolve_model_config (podcasts, one-voice TTS) builds Gradium
        models from the resolved pair, like ModelManager does."""
        from open_notebook.podcasts.models import _resolve_model_config

        model = Mock(provider="gradium", credential="credential:1")
        model.name = "default"
        model.get_credential_obj = AsyncMock(
            return_value=Mock(
                to_esperanto_config=Mock(
                    return_value={
                        "api_key": "k",
                        "base_url": "https://eu.api.gradium.ai",
                    }
                )
            )
        )
        with (
            patch("open_notebook.ai.models.Model.get", AsyncMock(return_value=model)),
            patch("open_notebook.ai.gradium.validate_url", AsyncMock()),
        ):
            provider, name, config = await _resolve_model_config("model:1")
        assert (provider, name) == ("gradium", "default")
        assert config["base_url"] == "https://eu.api.gradium.ai/api"


@pytest.mark.parametrize(
    "name, model_type, ok",
    [
        ("default", "text_to_speech", True),
        ("default", "speech_to_text", True),
        ("full-duplex-tts", "text_to_speech", True),
        ("full-duplex-tts", "speech_to_text", False),
        ("default", "language", False),
    ],
)
def test_registrable_model_types(name, model_type, ok):
    """Discovery lists names without types; Full-Duplex TTS must not
    become a speech-to-text model through "select all"."""
    assert (model_type_problem(name, model_type) is None) is ok


class TestModelConnectionTest:
    """Testing Full-Duplex TTS proves access to it (one-voice speech
    doesn't), and never holds the request longer than its timeout."""

    @staticmethod
    def esperanto_model(multi: AsyncMock):
        from esperanto.providers.tts.gradium import GradiumTextToSpeechModel

        model = GradiumTextToSpeechModel(api_key="k")
        model.agenerate_multi_speaker_speech = multi  # type: ignore[method-assign]
        return model

    @pytest.mark.asyncio
    async def test_two_line_dialogue(self):
        from open_notebook.ai.connection_tester import _test_gradium_full_duplex

        multi = AsyncMock(return_value=Mock(audio_data=b"RIFF1234"))
        ok, message = await _test_gradium_full_duplex(
            self.esperanto_model(multi), "full-duplex-tts"
        )
        assert (ok, message) == (True, "Audio generated: 8 bytes")
        assert multi.await_args is not None
        assert multi.await_args.kwargs["model_name"] == "full-duplex-tts"
        assert multi.await_args.kwargs["capacity_retries"] == 0
        # Esperanto refuses a single speaker for Full-Duplex TTS.
        speakers = multi.await_args.args[1]
        assert len({s["voice"] for s in speakers}) == 2

    @pytest.mark.asyncio
    async def test_bounded_end_to_end(self):
        import asyncio

        from open_notebook.ai import connection_tester

        async def never(*args, **kwargs):
            await asyncio.sleep(10)

        with patch.object(connection_tester, "_FULL_DUPLEX_TEST_TIMEOUT_S", 0.05):
            ok, message = await connection_tester._test_gradium_full_duplex(
                self.esperanto_model(AsyncMock(side_effect=never)), "full-duplex-tts"
            )
        assert ok is False
        assert "No answer" in message


@pytest.mark.asyncio
async def test_discovery_lists_both_modalities(monkeypatch):
    """ "default" exists for text-to-speech and speech-to-text; the
    Full-Duplex TTS model only for text-to-speech."""
    from open_notebook.ai.model_discovery import discover_gradium_models

    monkeypatch.setenv("GRADIUM_API_KEY", "k")
    models = await discover_gradium_models()
    assert sorted((m.name, m.model_type) for m in models) == [
        ("default", "speech_to_text"),
        ("default", "text_to_speech"),
        ("full-duplex-tts", "text_to_speech"),
    ]
