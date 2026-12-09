"""
Gradium multistream TTS client (open_notebook/ai/gradium.py).

The client runs against a local fake of the Gradium WebSocket so these tests
exercise the real websockets handshake, headers and the concurrent
send/receive loop. Each fake session is a coroutine scripting the server's
side of one connection, following the protocol in the module docstring.
"""

import asyncio
import base64
import io
import json
import socket
import ssl
from contextlib import asynccontextmanager
from http import HTTPStatus
from types import SimpleNamespace
from typing import Any, AsyncIterator, Awaitable, Callable, Dict, List
from unittest.mock import AsyncMock, Mock, patch

import httpx
import pytest
from websockets.asyncio.server import ServerConnection, serve

from open_notebook.ai.gradium import (
    _CAPACITY_ERROR,
    DialogueLine,
    GradiumCapacityError,
    GradiumError,
    _ssl_context,
    api_root,
    connection_settings,
    synthesize_dialogue,
    websocket_url,
)
from open_notebook.exceptions import ConfigurationError

Session = Callable[[ServerConnection, List[Dict[str, Any]]], Awaitable[None]]

FOOTER = "\nNeed more support? Contact support@example.invalid"


class FakeGradium:
    """Serves one scripted session per incoming connection, in order."""

    def __init__(self, sessions: List[Session]):
        self.sessions = sessions
        self.received: List[List[Dict[str, Any]]] = []
        self.api_keys: List[str] = []
        self.paths: List[str] = []

    async def handler(self, ws: ServerConnection) -> None:
        assert ws.request is not None
        self.api_keys.append(ws.request.headers.get("x-api-key", ""))
        self.paths.append(ws.request.path)
        messages: List[Dict[str, Any]] = []
        self.received.append(messages)
        await self.sessions[len(self.received) - 1](ws, messages)


@asynccontextmanager
async def fake_gradium(*sessions: Session) -> AsyncIterator[tuple[FakeGradium, str]]:
    fake = FakeGradium(list(sessions))
    async with serve(fake.handler, "127.0.0.1", 0) as server:
        port = next(iter(server.sockets)).getsockname()[1]
        yield fake, f"http://127.0.0.1:{port}/api"


async def recv(ws: ServerConnection, log: List[Dict[str, Any]]) -> Dict[str, Any]:
    msg = json.loads(await ws.recv())
    log.append(msg)
    return msg


def ready(speakers: int = 3) -> str:
    names = [f"speaker_{i}" for i in range(speakers)]
    return json.dumps(
        {
            "type": "ready",
            "request_id": "req-1",
            "model_name": "ckpt",
            "sample_rate": 48000,
            "text_stream_names": names,
            "audio_stream_names": ["tts"],
        }
    )


def frame(speaker_id: int) -> bytes:
    """A recognizable 4-byte PCM chunk per speaker."""
    return bytes([speaker_id + 1]) * 4


async def conversation(ws: ServerConnection, log: List[Dict[str, Any]]) -> None:
    """A healthy session: one audio frame and one word back per text line."""
    await recv(ws, log)  # setup
    await ws.send(ready())
    await conversation_body(ws, log)


async def conversation_body(ws: ServerConnection, log: List[Dict[str, Any]]) -> None:
    """After `ready`: answer each text line, then end the stream."""
    while (msg := await recv(ws, log))["type"] != "end_of_stream":
        speaker = msg["speaker_id"]
        await ws.send(
            json.dumps(
                {
                    "type": "audio",
                    "audio": base64.b64encode(frame(speaker)).decode(),
                    "stream_id": 0,
                }
            )
        )
        await ws.send(
            json.dumps({"type": "text", "text": "word", "stream_id": speaker})
        )
    await ws.send(json.dumps({"type": "end_of_stream"}))


def failing(message: str, *, repeat: int = 1, before_ready: bool = True) -> Session:
    async def session(ws: ServerConnection, log: List[Dict[str, Any]]) -> None:
        await recv(ws, log)
        if not before_ready:
            await ws.send(ready())
            await recv(ws, log)
        for _ in range(repeat):
            await ws.send(
                json.dumps({"type": "error", "message": message + FOOTER, "code": 1011})
            )
        await ws.close(1011, message)

    return session


async def run(base_url: str, lines: List[DialogueLine], **kwargs: Any):
    out = io.BytesIO()
    kwargs.setdefault("voice_ids", ["voice-a", "voice-b"])
    result = await synthesize_dialogue(
        lines,
        kwargs.pop("voice_ids"),
        out,
        api_key="test-key",
        base_url=base_url,
        **kwargs,
    )
    return result, out.getvalue()


SCRIPT = [
    DialogueLine(0, "Welcome back."),
    DialogueLine(1, "Glad to be here."),
    DialogueLine(0, "Let's start."),
]


class TestSession:
    @pytest.mark.asyncio
    async def test_script_reaches_gradium_in_order_with_its_voices(self):
        """The conversation is sent in order with each turn's speaker id, the
        voices map to speakers 0..n, and the mixed audio comes back as PCM in
        arrival order: that is what makes the episode sound right."""
        async with fake_gradium(conversation) as (fake, base_url):
            result, pcm = await run(base_url, SCRIPT)

        setup, *texts, eos = fake.received[0]
        assert fake.api_keys == ["test-key"]
        assert fake.paths == ["/api/speech/tts"]
        assert setup["type"] == "setup"
        assert setup["model_name"] == "tts-multistream"
        assert setup["voice_id"] == "voice-a"
        assert setup["additional_voice_ids"] == ["voice-b"]
        assert setup["output_format"] == "pcm"
        assert [(t["speaker_id"], t["text"]) for t in texts] == [
            (line.speaker_id, line.text) for line in SCRIPT
        ]
        assert eos == {"type": "end_of_stream"}
        assert pcm == frame(0) + frame(1) + frame(0)
        assert result.request_id == "req-1"
        assert result.sample_rate == 48000
        assert result.audio_bytes == len(pcm)
        assert result.words_per_speaker == {0: 2, 1: 1}

    @pytest.mark.asyncio
    async def test_llm_markup_cannot_reach_the_worker(self):
        """Transcripts are LLM output. Brackets and asterisks are parsed by
        the worker as backchannels, emotion tags and emphasis, and a
        malformed one ends the session, so they are neutralized."""
        line = DialogueLine(0, "It was [[wow]] **great**  [happy:-1]\n really")
        async with fake_gradium(conversation) as (fake, base_url):
            await run(base_url, [line])

        sent = fake.received[0][1]["text"]
        assert sent == "It was ((wow)) great (happy:-1) really"

    @pytest.mark.asyncio
    async def test_first_error_is_reported_without_support_footer(self):
        """The server can repeat an error several times; the first one is the
        user-facing failure, without the footer and with the request id."""
        async with fake_gradium(
            failing("speaker_id 3 out of range", repeat=3, before_ready=False)
        ) as (_, base_url):
            with pytest.raises(GradiumError) as exc_info:
                await run(base_url, SCRIPT)

        message = str(exc_info.value)
        assert message.startswith("Gradium error: speaker_id 3 out of range")
        assert "Need more support" not in message
        assert "req-1" in message

    @pytest.mark.asyncio
    async def test_capacity_error_is_retried_with_a_clean_output(self):
        """A capacity rejection is retried, and the retried session's audio
        replaces (not appends to) the first."""

        async def partial_then_busy(ws, log):
            await recv(ws, log)
            await ws.send(ready())
            await ws.send(
                json.dumps(
                    {"type": "audio", "audio": base64.b64encode(b"junk").decode()}
                )
            )
            await ws.send(
                json.dumps({"type": "error", "message": f"{_CAPACITY_ERROR}."})
            )

        async with fake_gradium(partial_then_busy, conversation) as (fake, base_url):
            _, pcm = await run(base_url, SCRIPT, capacity_backoff_s=0)

        assert len(fake.received) == 2
        assert pcm == frame(0) + frame(1) + frame(0)

    @pytest.mark.asyncio
    async def test_capacity_retries_are_bounded(self):
        busy = failing(f"{_CAPACITY_ERROR}. Please try again.")
        async with fake_gradium(busy, busy) as (fake, base_url):
            with pytest.raises(GradiumCapacityError):
                await run(base_url, SCRIPT, capacity_retries=1, capacity_backoff_s=0)
        assert len(fake.received) == 2

    @pytest.mark.asyncio
    async def test_setup_errors_are_not_retried(self):
        """Only capacity is transient; a bad model or voice fails at once."""
        async with fake_gradium(failing("Unknown model 'tts-multistream'.")) as (
            fake,
            base_url,
        ):
            with pytest.raises(GradiumError, match="Unknown model"):
                await run(base_url, SCRIPT, capacity_backoff_s=0)
        assert len(fake.received) == 1

    @pytest.mark.asyncio
    async def test_model_with_too_few_speakers_is_refused(self):
        """A session whose model serves fewer speakers than the profile has
        is refused instead of voicing part of the cast."""

        async def one_speaker_model(ws, log):
            await recv(ws, log)
            await ws.send(ready(speakers=1))
            await ws.wait_closed()

        async with fake_gradium(one_speaker_model) as (_, base_url):
            with pytest.raises(GradiumError, match="serves 1 speaker"):
                await run(base_url, SCRIPT)

    @pytest.mark.asyncio
    async def test_stuck_session_times_out(self):
        """A server that stops talking fails the job instead of hanging the
        worker forever."""

        async def silent(ws, log):
            await recv(ws, log)
            await ws.send(ready())
            await ws.wait_closed()

        async with fake_gradium(silent) as (_, base_url):
            with pytest.raises(GradiumError, match="sent nothing"):
                await run(base_url, SCRIPT, idle_timeout_s=0.2)

    @pytest.mark.asyncio
    async def test_close_without_end_of_stream_is_a_failure(self):
        """A dropped connection must not pass for a finished (truncated) episode."""

        async def drop(ws, log):
            await recv(ws, log)
            await ws.send(ready())
            await ws.close(1011, "worker crashed")

        async with fake_gradium(drop) as (_, base_url):
            with pytest.raises(GradiumError, match="close code 1011: worker crashed"):
                await run(base_url, SCRIPT)


class TestInputValidation:
    """Rejected before any network call: base_url points nowhere."""

    @pytest.mark.asyncio
    async def test_speaker_without_voice_is_rejected(self):
        """A speaker id without a voice is rejected before any network call."""
        with pytest.raises(ValueError, match="speaker_id 2 has no voice"):
            await run("http://unused.invalid", [DialogueLine(2, "hi")])

    @pytest.mark.asyncio
    async def test_too_many_voices_is_rejected(self):
        with pytest.raises(ValueError, match="1 to 3 voices"):
            await run("http://unused.invalid", SCRIPT, voice_ids=["a", "b", "c", "d"])

    @pytest.mark.asyncio
    async def test_empty_script_is_rejected(self):
        with pytest.raises(ValueError, match="no text"):
            await run("http://unused.invalid", [DialogueLine(0, " ** \n ")])


class TestUrls:
    """Credentials store the REST API root; bare and regional hosts work."""

    @pytest.mark.parametrize(
        "base_url, root, ws",
        [
            (
                None,
                "https://api.gradium.ai/api",
                "wss://api.gradium.ai/api/speech/tts",
            ),
            (
                "https://eu.api.gradium.ai",
                "https://eu.api.gradium.ai/api",
                "wss://eu.api.gradium.ai/api/speech/tts",
            ),
            (
                "https://us.api.gradium.ai/api/",
                "https://us.api.gradium.ai/api",
                "wss://us.api.gradium.ai/api/speech/tts",
            ),
        ],
    )
    def test_base_url_normalization(self, base_url, root, ws):
        assert api_root(base_url) == root
        assert websocket_url(base_url) == ws

    def test_non_http_base_url_is_rejected(self):
        with pytest.raises(ValueError):
            api_root("ftp://api.gradium.ai")


class TestRobustness:
    @pytest.mark.asyncio
    async def test_capacity_rejection_in_close_reason_is_retried(self):
        """Capacity can be signalled by the close frame alone, without an
        error message first; it is still transient."""

        async def busy_close(ws, log):
            await recv(ws, log)
            await ws.close(1011, f"{_CAPACITY_ERROR}.")

        async with fake_gradium(busy_close, conversation) as (fake, base_url):
            _, pcm = await run(base_url, SCRIPT, capacity_backoff_s=0)
        assert len(fake.received) == 2
        assert pcm == frame(0) + frame(1) + frame(0)

    @pytest.mark.asyncio
    async def test_malformed_audio_is_a_gradium_error(self):
        """A bad frame fails the session with the provider's error type, so
        callers handle one exception type instead of library internals."""

        async def bad_audio(ws, log):
            await recv(ws, log)
            await ws.send(ready())
            await ws.send(json.dumps({"type": "audio", "audio": "not base64!"}))
            await ws.wait_closed()

        async with fake_gradium(bad_audio) as (_, base_url):
            with pytest.raises(GradiumError, match="malformed message"):
                await run(base_url, SCRIPT)


class TestTls:
    """The WebSocket honours the same ESPERANTO_SSL_* settings as the REST
    connection test, so Test Connection and generation agree."""

    @pytest.fixture(autouse=True)
    def clean_env(self, monkeypatch):
        monkeypatch.delenv("ESPERANTO_SSL_CA_BUNDLE", raising=False)
        monkeypatch.delenv("ESPERANTO_SSL_VERIFY", raising=False)

    def test_plain_ws_has_no_tls(self):
        assert _ssl_context("ws://127.0.0.1/api/speech/tts") is None

    def test_default_uses_system_trust_store(self):
        assert _ssl_context("wss://api.gradium.ai/api/speech/tts") is None

    def test_ca_bundle_is_used(self, monkeypatch):
        import certifi

        monkeypatch.setenv("ESPERANTO_SSL_CA_BUNDLE", certifi.where())
        context = _ssl_context("wss://api.gradium.ai/api/speech/tts")
        assert context is not None
        assert context.verify_mode == ssl.CERT_REQUIRED
        assert context.check_hostname is True

    def test_verification_can_be_disabled(self, monkeypatch):
        monkeypatch.setenv("ESPERANTO_SSL_VERIFY", "false")
        context = _ssl_context("wss://api.gradium.ai/api/speech/tts")
        assert context is not None
        assert context.verify_mode == ssl.CERT_NONE
        assert context.check_hostname is False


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


class TestAddressVetting:
    """The key goes only to the vetted address of the configured host."""

    def test_plain_http_only_for_local_hosts(self):
        """The API key travels in a header: no cleartext to public hosts,
        and link-local (cloud metadata) doesn't count as local."""
        with pytest.raises(ValueError, match="https"):
            api_root("http://api.gradium.ai")
        with pytest.raises(ValueError, match="https"):
            api_root("http://169.254.169.254")
        assert api_root("http://127.0.0.1:9000") == "http://127.0.0.1:9000/api"
        assert api_root("http://10.0.0.5/api") == "http://10.0.0.5/api"

    @pytest.mark.asyncio
    async def test_hostname_resolving_to_metadata_is_refused(self):
        """Checked at connection time, not only when the credential was
        saved, so DNS can't be switched to a metadata address in between."""
        metadata = [(socket.AF_INET, 0, 0, "", ("169.254.169.254", 443))]
        with patch("socket.getaddrinfo", return_value=metadata):
            with pytest.raises(GradiumError, match="link-local"):
                await run("https://gradium.example", SCRIPT)

    @pytest.mark.asyncio
    async def test_cross_origin_redirect_is_not_followed(self):
        """A redirect to another host would carry the x-api-key header; the
        other host must never see the connection."""
        async with fake_gradium(conversation) as (other, other_url):
            port = other_url.split(":")[2].split("/")[0]

            def redirect(connection, request):
                response = connection.respond(HTTPStatus.FOUND, "")
                response.headers["Location"] = f"ws://localhost:{port}/api/speech/tts"
                return response

            async with serve(
                lambda ws: ws.wait_closed(),
                "127.0.0.1",
                0,
                process_request=redirect,
            ) as server:
                own_port = next(iter(server.sockets)).getsockname()[1]
                with pytest.raises(GradiumError, match="cross-origin redirect"):
                    await run(f"http://127.0.0.1:{own_port}/api", SCRIPT)

        assert other.api_keys == []


class TestLimits:
    @pytest.mark.asyncio
    async def test_audio_beyond_the_cap_aborts_the_session(self):
        """An endpoint that keeps streaming can't fill the disk: the session
        stops past max_audio_s of audio (12 bytes here, against ~10)."""
        async with fake_gradium(conversation) as (_, base_url):
            with pytest.raises(GradiumError, match="more than"):
                await run(base_url, SCRIPT, max_audio_s=10 / 96000)

    @pytest.mark.asyncio
    async def test_session_past_the_deadline_aborts(self):
        """Messages reset the idle timeout, so a chatty endpoint needs an
        overall deadline to release the worker."""

        async def chatty(ws, log):
            await recv(ws, log)
            await ws.send(ready())
            while True:
                await ws.send(json.dumps({"type": "keepalive"}))
                await asyncio.sleep(0.01)

        with patch("open_notebook.ai.gradium._DEADLINE_MARGIN_S", 0.2):
            async with fake_gradium(chatty) as (_, base_url):
                with pytest.raises(GradiumError, match="ran past"):
                    await run(base_url, SCRIPT, max_audio_s=0.1)

    @pytest.mark.asyncio
    async def test_no_audio_is_a_failure(self):
        """The model test and the podcast both need audio: a session that
        ends without any is an error, not a success with 0 bytes."""

        async def mute(ws, log):
            await recv(ws, log)
            await ws.send(ready())
            while (await recv(ws, log))["type"] != "end_of_stream":
                pass
            await ws.send(json.dumps({"type": "end_of_stream"}))

        async with fake_gradium(mute) as (_, base_url):
            with pytest.raises(GradiumError, match="no audio"):
                await run(base_url, SCRIPT)

    @pytest.mark.asyncio
    async def test_malformed_word_timing_is_ignored(self):
        """Word timings only feed a warning; a bad one must not fail a
        session that is producing audio."""

        async def odd_timing(ws, log):
            await recv(ws, log)
            await ws.send(ready())
            await ws.send(json.dumps({"type": "text", "text": "w", "stream_id": "x"}))
            await conversation_body(ws, log)

        async with fake_gradium(odd_timing) as (_, base_url):
            _, pcm = await run(base_url, SCRIPT)
        assert pcm == frame(0) + frame(1) + frame(0)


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
