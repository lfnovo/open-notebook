"""
Client for Gradium's multistream text-to-speech WebSocket.

Multistream renders a whole conversation in one session: two or three voices
generated together, each speaker hearing the others. Esperanto's
text-to-speech interface is one text in one voice per call, so it cannot
express this; the client lives here instead (see ADR-0XX and PDR-0XX).

Protocol, in order:

1. Open ``wss://<host>/api/speech/tts`` with the ``x-api-key`` header and send
   a ``setup`` message naming the model, ``voice_id`` (speaker 0) and
   ``additional_voice_ids`` (speakers 1, 2).
2. Wait for ``ready``. It lists one text stream per speaker the model serves
   (possibly more than the voices sent) and, in the default mixed output mode,
   a single audio stream.
3. Send one ``text`` message per turn with an integer ``speaker_id``, then
   ``end_of_stream``. Audio frames (base64 PCM, 48 kHz s16le mono) and word
   timings flow back meanwhile, so sending and receiving run concurrently.
4. The server answers ``end_of_stream`` and closes. ``error`` is terminal and
   may be repeated: the first one wins.
"""

import asyncio
import base64
import ipaddress
import json
import os
import ssl
import time
from collections import Counter
from dataclasses import dataclass, field
from typing import Any, BinaryIO, Dict, Mapping, Optional, Sequence, Tuple
from urllib.parse import urlsplit, urlunsplit

from loguru import logger
from websockets.asyncio.client import ClientConnection, connect
from websockets.exceptions import ConnectionClosed, InvalidHandshake, InvalidStatus

from open_notebook.domain.credential import Credential
from open_notebook.exceptions import ConfigurationError
from open_notebook.utils.ssl_config import httpx_verify_setting
from open_notebook.utils.url_validation import prepare_pinned_http_target

PROVIDER_NAME = "gradium"
DEFAULT_BASE_URL = "https://api.gradium.ai/api"
MULTISTREAM_MODEL = "tts-multistream"
# A public catalog voice (Marlowe, en-US), used by the model connection test.
TEST_VOICE_ID = "Bla6SbVMczYnOhfK"

# Speakers the multistream model serves. The server enforces it too, but
# checking up front avoids spending the outline and transcript LLM calls on
# an episode that cannot be voiced.
MAX_SPEAKERS = 3

# One audio frame is 3840 samples of s16le, about 10 KB once base64-encoded.
# The limit only guards against a runaway message; it is far above any frame.
_MAX_MESSAGE_BYTES = 4 * 1024 * 1024
# Silence on the socket longer than this means the session is stuck. Every
# 80 ms of audio is one message, so a healthy session is never quiet for long;
# the wait for a free worker happens before `ready` and gets the same budget.
DEFAULT_IDLE_TIMEOUT_S = 120.0
# Upper bound on the audio a session may return: the longest session Gradium's
# published plans allow (7200 s). Bounds disk use and the session's wall-clock
# time, which also gets a margin for the wait before `ready`.
DEFAULT_MAX_AUDIO_S = 7200.0
_DEADLINE_MARGIN_S = 900.0
# Prefix of the server's retryable "no capacity right now" error.
_CAPACITY_ERROR = "No worker currently available"

# Characters the worker parses as markup inside `text` (backchannels, emotion
# tags, emphasis). A malformed control ends the session, so text we did not
# write (the transcript is LLM output) must not carry them.
_MARKUP_ESCAPES = str.maketrans({"[": "(", "]": ")", "*": None})


class GradiumError(RuntimeError):
    """A multistream session failed. The message is safe to show to users."""

    def __init__(self, message: str, *, request_id: Optional[str] = None):
        if request_id:
            message = f"{message} (Gradium request_id: {request_id})"
        super().__init__(message)
        self.request_id = request_id


class GradiumCapacityError(GradiumError):
    """No worker was free to take the session. Retryable."""


@dataclass(frozen=True)
class DialogueLine:
    speaker_id: int
    text: str


@dataclass
class SessionResult:
    request_id: Optional[str]
    sample_rate: int
    audio_bytes: int
    # Words spoken per speaker, from the server's word-timing replies.
    words_per_speaker: Dict[int, int] = field(default_factory=dict)


def _is_local_host(host: str) -> bool:
    if host == "localhost":
        return True
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        return False
    # is_private covers link-local (169.254.0.0/16, cloud metadata): exclude it.
    if address.is_link_local:
        return False
    return address.is_loopback or address.is_private


def api_root(base_url: Optional[str]) -> str:
    """Normalized REST API root for a configured base URL.

    The base URL is the API root (``https://api.gradium.ai/api``, or the
    ``eu.`` / ``us.`` regional hosts). A bare host gets the ``/api`` root.
    Plain http is refused except for loopback and private addresses (a
    self-hosted proxy): the API key travels in a header.
    """
    parts = urlsplit((base_url or DEFAULT_BASE_URL).strip())
    if parts.scheme not in ("https", "http") or not parts.hostname:
        raise ValueError(f"Invalid Gradium base URL: {base_url!r}")
    if parts.scheme == "http" and not _is_local_host(parts.hostname):
        raise ValueError(f"Gradium base URL must use https: {base_url!r}")
    path = parts.path.rstrip("/") or "/api"
    return urlunsplit((parts.scheme, parts.netloc, path, "", ""))


def websocket_url(base_url: Optional[str]) -> str:
    """Multistream WebSocket URL for a configured base URL."""
    root = api_root(base_url)
    scheme, rest = root.split("://", 1)
    return f"{'wss' if scheme == 'https' else 'ws'}://{rest}/speech/tts"


async def connection_settings(
    config: Mapping[str, Any],
) -> Tuple[str, Optional[str]]:
    """API key and base URL for a resolved model config, always as a pair.

    - A linked credential (non-empty config) supplies both.
    - Without one, the provider's default credential supplies both. The
      environment is not read back: provisioning writes the key and the base
      URL into it independently, so it can hold a key from one place and a
      URL from another.
    - With no Gradium credential at all, GRADIUM_API_KEY and GRADIUM_BASE_URL.

    Raises:
        ConfigurationError: the chosen source has no API key.
    """
    if not config:
        credentials = await Credential.get_by_provider(PROVIDER_NAME)
        if credentials:
            config = credentials[0].to_esperanto_config()
    if config:
        api_key, base_url = config.get("api_key"), config.get("base_url")
    else:
        api_key = os.environ.get("GRADIUM_API_KEY")
        base_url = os.environ.get("GRADIUM_BASE_URL")
    if not api_key:
        raise ConfigurationError(
            "No Gradium API key: set one on the Gradium credential linked to "
            "the voice model, or set GRADIUM_API_KEY."
        )
    return api_key, base_url or None


def _ssl_context(url: str) -> Optional[ssl.SSLContext]:
    """TLS settings shared with the rest of the app (ESPERANTO_SSL_*)."""
    if not url.startswith("wss://"):
        return None
    verify = httpx_verify_setting()
    if verify is True:
        return None  # websockets' default: system trust store
    if isinstance(verify, str):
        return ssl.create_default_context(cafile=verify)
    context = ssl.create_default_context()
    context.check_hostname = False
    context.verify_mode = ssl.CERT_NONE
    return context


def sanitize_text(text: str) -> str:
    """Neutralize Gradium script markup and collapse whitespace."""
    return " ".join(text.translate(_MARKUP_ESCAPES).split())


def _first_line(message: object) -> str:
    # The server appends a support footer after the first newline.
    return str(message or "").split("\n", 1)[0].strip()


def _error_class(message: str) -> type[GradiumError]:
    return GradiumCapacityError if message.startswith(_CAPACITY_ERROR) else GradiumError


async def synthesize_dialogue(
    lines: Sequence[DialogueLine],
    voice_ids: Sequence[str],
    pcm_out: BinaryIO,
    *,
    api_key: str,
    model_name: str = MULTISTREAM_MODEL,
    base_url: Optional[str] = None,
    idle_timeout_s: float = DEFAULT_IDLE_TIMEOUT_S,
    max_audio_s: float = DEFAULT_MAX_AUDIO_S,
    capacity_retries: int = 2,
    capacity_backoff_s: float = 10.0,
) -> SessionResult:
    """Render a conversation in one multistream session.

    Writes the mixed track as raw PCM (s16le mono at ``sample_rate``) to
    ``pcm_out``, which must be seekable so a retried session starts clean.
    A session returning more than ``max_audio_s`` of audio, or running past
    that plus a margin, is aborted.

    Raises:
        ValueError: invalid input (no voices, too many, unknown speaker id,
            nothing to say, bad base URL). Raised before any network call.
        GradiumError: the session failed or returned no audio.
    """
    if not 1 <= len(voice_ids) <= MAX_SPEAKERS:
        raise ValueError(
            f"Gradium multistream takes 1 to {MAX_SPEAKERS} voices, "
            f"got {len(voice_ids)}"
        )
    if not all(voice_ids):
        raise ValueError("Every Gradium speaker needs a voice id")
    script = []
    for line in lines:
        # Range-check against the voices sent; the server's own check is not
        # relied on.
        if not 0 <= line.speaker_id < len(voice_ids):
            raise ValueError(
                f"speaker_id {line.speaker_id} has no voice "
                f"({len(voice_ids)} voices configured)"
            )
        text = sanitize_text(line.text)
        if text:
            script.append(DialogueLine(line.speaker_id, text))
    if not script:
        raise ValueError("The dialogue has no text to speak")

    url = websocket_url(base_url)
    ssl_context = _ssl_context(url)
    limits = _Limits(idle_timeout_s, max_audio_s)
    for attempt in range(capacity_retries + 1):
        pcm_out.seek(0)
        pcm_out.truncate()
        try:
            return await _run_session(
                url,
                ssl_context,
                api_key,
                model_name,
                voice_ids,
                script,
                pcm_out,
                limits,
            )
        except GradiumCapacityError:
            if attempt == capacity_retries:
                raise
            delay = capacity_backoff_s * (attempt + 1)
            logger.warning(
                f"Gradium has no free multistream worker, retrying in {delay:.0f}s "
                f"(attempt {attempt + 1}/{capacity_retries})"
            )
            await asyncio.sleep(delay)
    raise AssertionError("unreachable")


@dataclass(frozen=True)
class _Limits:
    idle_timeout_s: float
    max_audio_s: float

    @property
    def deadline_s(self) -> float:
        return self.max_audio_s + _DEADLINE_MARGIN_S


async def _pinned_address(url: str) -> Tuple[str, int]:
    """Resolve the WebSocket host once and vet the address, as every other
    outbound call to a configurable URL does (prepare_pinned_http_target):
    no link-local or metadata address, no DNS rebinding between the check
    and the connection. Returns (ip, port) to connect to."""
    parts = urlsplit(url)
    secure = parts.scheme == "wss"
    port = parts.port or (443 if secure else 80)
    http_url = urlunsplit(
        ("https" if secure else "http", parts.netloc, parts.path, "", "")
    )
    try:
        target = await prepare_pinned_http_target(http_url, PROVIDER_NAME)
    except ValueError as e:
        raise GradiumError(f"Refusing to connect to {url}: {e}") from e
    host = urlsplit(target.url).hostname
    assert host is not None  # prepare_pinned_http_target checked it
    return host, port


async def _run_session(
    url: str,
    ssl_context: Optional[ssl.SSLContext],
    api_key: str,
    model_name: str,
    voice_ids: Sequence[str],
    script: Sequence[DialogueLine],
    pcm_out: BinaryIO,
    limits: _Limits,
) -> SessionResult:
    setup = {
        "type": "setup",
        "model_name": model_name,
        "voice_id": voice_ids[0],
        "additional_voice_ids": list(voice_ids[1:]),
        "output_format": "pcm",
        # Without a log level the server sends no warnings at all.
        "log_level": "warning",
    }
    host, port = await _pinned_address(url)
    # An explicit host makes websockets connect to the vetted address (Host
    # header and TLS name still come from the URL) and refuse cross-origin
    # redirects, which would otherwise carry the x-api-key header along.
    connect_kwargs: Dict[str, Any] = {"host": host, "port": port}
    if ssl_context is not None:
        connect_kwargs["ssl"] = ssl_context
    try:
        ws = await connect(
            url,
            additional_headers={"x-api-key": api_key},
            max_size=_MAX_MESSAGE_BYTES,
            open_timeout=30,
            **connect_kwargs,
        )
    except InvalidStatus as e:
        status = e.response.status_code
        if status in (401, 403):
            raise GradiumError(f"Gradium rejected the API key (HTTP {status})") from e
        raise GradiumError(f"Gradium refused the connection (HTTP {status})") from e
    except ValueError as e:
        # websockets refusing a redirect it won't follow (cross-origin with a
        # pinned host, or wss -> ws).
        raise GradiumError(f"Gradium refused the connection: {e}") from e
    except (OSError, InvalidHandshake) as e:  # OSError includes TimeoutError
        raise GradiumError(f"Cannot reach Gradium at {url}: {e}") from e

    async with ws:
        try:
            await ws.send(json.dumps(setup))
        except ConnectionClosed as e:
            raise _closed_error(e, None) from e
        return await _converse(ws, voice_ids, script, pcm_out, limits)


def _closed_error(e: ConnectionClosed, request_id: Optional[str]) -> GradiumError:
    code = e.rcvd.code if e.rcvd else None
    reason = _first_line(e.rcvd.reason) if e.rcvd else ""
    detail = ""
    if code:
        detail = f" (close code {code}{': ' + reason if reason else ''})"
    return _error_class(reason)(
        f"Gradium closed the session before it finished{detail}",
        request_id=request_id,
    )


async def _converse(
    ws: ClientConnection,
    voice_ids: Sequence[str],
    script: Sequence[DialogueLine],
    pcm_out: BinaryIO,
    limits: _Limits,
) -> SessionResult:
    deadline = time.monotonic() + limits.deadline_s
    max_audio_bytes: Optional[int] = None
    request_id: Optional[str] = None
    result: Optional[SessionResult] = None
    words: Counter[int] = Counter()
    sender: Optional[asyncio.Task[None]] = None

    async def send_script() -> None:
        for line in script:
            await ws.send(
                json.dumps(
                    {"type": "text", "text": line.text, "speaker_id": line.speaker_id}
                )
            )
        await ws.send(json.dumps({"type": "end_of_stream"}))

    try:
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise GradiumError(
                    f"Gradium session ran past {limits.deadline_s:.0f}s",
                    request_id=request_id,
                )
            try:
                raw = await asyncio.wait_for(
                    ws.recv(), timeout=min(limits.idle_timeout_s, remaining)
                )
            except asyncio.TimeoutError:
                if time.monotonic() >= deadline:
                    raise GradiumError(
                        f"Gradium session ran past {limits.deadline_s:.0f}s",
                        request_id=request_id,
                    ) from None
                raise GradiumError(
                    f"Gradium sent nothing for {limits.idle_timeout_s:.0f}s",
                    request_id=request_id,
                ) from None
            except ConnectionClosed as e:
                raise _closed_error(e, request_id) from e

            if isinstance(raw, bytes):
                continue  # The protocol is JSON text; ignore anything else.
            try:
                msg = json.loads(raw)
                if not isinstance(msg, dict):
                    continue
                kind = msg.get("type")

                if kind == "ready":
                    request_id = msg.get("request_id")
                    speakers = msg.get("text_stream_names") or []
                    if len(speakers) < len(voice_ids):
                        raise GradiumError(
                            f"The model serves {len(speakers)} speaker(s), "
                            f"{len(voice_ids)} voices were configured",
                            request_id=request_id,
                        )
                    result = SessionResult(
                        request_id=request_id,
                        sample_rate=int(msg.get("sample_rate") or 48000),
                        audio_bytes=0,
                    )
                    # s16le mono: 2 bytes per sample.
                    max_audio_bytes = int(limits.max_audio_s * result.sample_rate * 2)
                    logger.info(
                        f"Gradium multistream session ready: request_id={request_id} "
                        f"model={msg.get('model_ext') or msg.get('model_name')}"
                    )
                    sender = asyncio.create_task(send_script())
                elif kind == "audio":
                    # Mixed mode: one stream, every voice in it.
                    if result is None or msg.get("stream_id", 0) != 0:
                        continue
                    chunk = base64.b64decode(msg["audio"], validate=True)
                    result.audio_bytes += len(chunk)
                    if max_audio_bytes is not None and (
                        result.audio_bytes > max_audio_bytes
                    ):
                        raise GradiumError(
                            f"Gradium returned more than {limits.max_audio_s:.0f}s "
                            "of audio",
                            request_id=request_id,
                        )
                    pcm_out.write(chunk)
                elif kind == "text":
                    # Word timings only feed the silent-speaker warning: a
                    # malformed one is skipped, not fatal.
                    try:
                        stream = int(msg.get("stream_id") or 0)
                    except (TypeError, ValueError):
                        continue
                    # Vocal bursts come back as "[laughter]"-style words.
                    if not str(msg.get("text", "")).startswith("["):
                        words[stream] += 1
                elif kind == "log":
                    logger.warning(
                        f"Gradium [{msg.get('level')}] "
                        f"{_first_line(msg.get('message'))} (request_id={request_id})"
                    )
                elif kind == "error":
                    message = _first_line(msg.get("message")) or "unknown error"
                    raise _error_class(message)(
                        f"Gradium error: {message}", request_id=request_id
                    )
                elif kind == "cancelled":
                    raise GradiumError(
                        "Gradium cancelled the session", request_id=request_id
                    )
                elif kind == "end_of_stream":
                    break
                # Unknown types: the protocol may grow; ignore them.
            except (KeyError, TypeError, ValueError) as e:  # incl. JSON, base64
                raise GradiumError(
                    f"Gradium sent a malformed message: {e}", request_id=request_id
                ) from e

        if result is None:
            raise GradiumError("Gradium ended the session before it was ready")
        if sender is not None:
            try:
                await sender  # Surface a send failure instead of dropping it.
            except ConnectionClosed as e:
                raise _closed_error(e, request_id) from e
    finally:
        if sender is not None:
            if not sender.done():
                sender.cancel()
            # Retrieve its outcome so a failed send is never left unobserved.
            await asyncio.gather(sender, return_exceptions=True)

    if result.audio_bytes == 0:
        raise GradiumError("Gradium returned no audio", request_id=request_id)
    result.words_per_speaker = dict(words)
    used = {line.speaker_id for line in script}
    silent = sorted(used - set(words))
    if silent:
        # The server doesn't error on this; it is how a line routed to the
        # wrong speaker shows up.
        logger.warning(
            f"Gradium returned no words for speaker(s) {silent} "
            f"(request_id={request_id})"
        )
    return result
