"""
Connection testing for AI providers.

This module provides functionality to test if a provider's API key is valid
by making minimal API calls to each provider, and to test individual model
configurations end-to-end.
"""

import asyncio
import io
import json
import os
import re
import struct
from typing import Dict, Optional, Tuple

import httpx
from esperanto import (
    EmbeddingModel,
    LanguageModel,
    SpeechToTextModel,
    TextToSpeechModel,
)
from esperanto.common_types import ChatCompletion
from loguru import logger

from open_notebook.ai.provider_registry import PROVIDERS
from open_notebook.utils.ssl_config import httpx_verify_setting
from open_notebook.utils.url_validation import prepare_pinned_http_target


def _is_vertex_credentials_file_error(exc: Exception) -> bool:
    """
    True if `exc` came from loading a Vertex service-account file
    (credentials_path - free text, no path validation; see
    open_notebook/ai/key_provider.py).

    Google's auth library raises distinguishable exceptions for "file
    missing" (FileNotFoundError, an OSError), "not valid JSON"
    (json.JSONDecodeError), and "valid JSON but wrong shape"
    (google.auth.exceptions.GoogleAuthError) - confirmed by direct
    reproduction. Echoing any of these back to an API caller turns
    credential/model testing into a filesystem oracle: an attacker who can
    create/test a Vertex credential could probe for the existence and
    contents-shape of arbitrary files on the server. Callers should catch
    these and return one generic message instead of the raw exception text.

    Network failures are excluded even though they'd otherwise match
    (ConnectionError/TimeoutError are OSError subclasses, TransportError a
    GoogleAuthError subclass): they say nothing about the credentials file,
    and classifying them here would tell a user with a blocked network to
    go debug their file path. Letting them fall through reveals only the
    error's category ("connection error"), which keeps the oracle closed.
    """
    from google.auth.exceptions import GoogleAuthError, TransportError

    if isinstance(exc, (ConnectionError, TimeoutError, TransportError)):
        return False
    return isinstance(exc, (OSError, json.JSONDecodeError, GoogleAuthError))


# Test models for each provider - uses minimal/cheapest models for testing.
# Derived from the provider registry (the source of truth for test models).
# Format: (model_name, model_type); None model = dynamic (first available).
#
# Prefer a provider-maintained floating alias where one exists, so a model
# retirement doesn't silently break the connection test (see #970: Google
# hard-shuts-down Gemini model ids on a schedule). `gemini-flash-latest`
# is Google's alias for the current stable Flash model and moves forward on
# its own. The provider test also no longer treats a model-level failure as
# a connection failure (see `_connection_failure_reason`), so even if an
# alias ever breaks, the test still reports the credentials correctly.
TEST_MODELS: Dict[str, Tuple[Optional[str], str]] = {
    name: (spec.test_model, spec.test_model_type) for name, spec in PROVIDERS.items()
}


def normalize_anthropic_compatible_base_url(base_url: str) -> str:
    """Return an Anthropic-compatible API base URL ending in ``/v1``.

    Accepts a bare host, a `/v1` URL, or a `/v1/models` URL and collapses them
    all to the `/v1` form so callers can append `/models` exactly once.
    """
    normalized_url = base_url.strip().rstrip("/")
    if normalized_url.endswith("/models"):
        normalized_url = normalized_url.removesuffix("/models").rstrip("/")
    return normalized_url if normalized_url.endswith("/v1") else f"{normalized_url}/v1"


async def _test_azure_connection(
    endpoint: Optional[str] = None,
    api_key: Optional[str] = None,
    api_version: Optional[str] = None,
) -> Tuple[bool, str]:
    """
    Test Azure OpenAI connectivity by listing models.

    Azure requires deployment names which vary per user, so instead of
    invoking a model, we list available models to validate credentials.
    """
    test_endpoint = endpoint or os.environ.get("AZURE_OPENAI_ENDPOINT")
    test_api_key = api_key or os.environ.get("AZURE_OPENAI_API_KEY")
    test_api_version = api_version or os.environ.get(
        "AZURE_OPENAI_API_VERSION", PROVIDERS["azure"].default_api_version
    )

    if not test_endpoint:
        return False, "No Azure endpoint configured"
    if not test_api_key:
        return False, "No Azure API key configured"

    # Strip trailing slash to avoid double-slash in URL
    test_endpoint = test_endpoint.rstrip("/")

    try:
        # Pin DNS at request time (closes rebinding TOCTOU left by validate_url alone).
        models_url = f"{test_endpoint}/openai/models?api-version={test_api_version}"
        target = await prepare_pinned_http_target(models_url, "azure")
        headers = dict(target.headers)
        headers["api-key"] = test_api_key
        async with httpx.AsyncClient(
            timeout=10.0, verify=httpx_verify_setting()
        ) as client:
            response = await client.get(
                target.url,
                headers=headers,
                extensions=target.extensions,
            )

            if response.status_code == 200:
                data = response.json()
                models = data.get("data", [])
                count = len(models)
                if count > 0:
                    names = [m.get("id", "unknown") for m in models[:3]]
                    name_list = ", ".join(names)
                    if count > 3:
                        name_list += f" (+{count - 3} more)"
                    return True, f"Connected. {count} models: {name_list}"
                else:
                    return True, "Connected successfully (no models found)"
            elif response.status_code == 401:
                return False, "Invalid API key"
            elif response.status_code == 403:
                return False, "API key lacks required permissions"
            else:
                return False, f"Azure returned status {response.status_code}"

    except ValueError as e:
        return False, str(e)
    except httpx.ConnectError:
        return False, "Cannot connect to Azure endpoint. Check the URL."
    except httpx.TimeoutException:
        return False, "Connection timed out. Check the endpoint URL."
    except Exception as e:
        return False, f"Connection error: {str(e)[:100]}"


async def _test_ollama_connection(base_url: str) -> Tuple[bool, str]:
    """Test Ollama server connectivity."""
    try:
        # Pin DNS at request time (closes rebinding TOCTOU left by validate_url alone).
        target = await prepare_pinned_http_target(
            f"{base_url.rstrip('/')}/api/tags", "ollama"
        )
        async with httpx.AsyncClient(
            timeout=10.0, verify=httpx_verify_setting()
        ) as client:
            # Try /api/tags endpoint (standard Ollama)
            response = await client.get(
                target.url,
                headers=dict(target.headers),
                extensions=target.extensions,
            )

            if response.status_code == 200:
                data = response.json()
                models = data.get("models", [])
                model_count = len(models)

                if model_count > 0:
                    model_names = [m.get("name", "unknown") for m in models[:3]]
                    model_list = ", ".join(model_names)
                    if model_count > 3:
                        model_list += f" (+{model_count - 3} more)"
                    return (
                        True,
                        f"Connected. {model_count} models available: {model_list}",
                    )
                else:
                    return True, "Connected successfully (no models listed)"
            elif response.status_code == 401:
                return False, "Invalid API key"
            elif response.status_code == 403:
                return False, "API key lacks required permissions"
            else:
                return False, f"Server returned status {response.status_code}"

    except ValueError as e:
        return False, str(e)
    except httpx.ConnectError:
        return False, "Cannot connect to Ollama. Check if Ollama server is running."
    except httpx.TimeoutException:
        return False, "Connection timed out. Check if Ollama server is accessible."
    except Exception as e:
        return False, f"Connection error: {str(e)[:100]}"


async def _test_openai_compatible_connection(
    base_url: str, api_key: Optional[str] = None
) -> Tuple[bool, str]:
    """Test OpenAI-compatible server connectivity."""
    try:
        # Pin DNS at request time (closes rebinding TOCTOU left by validate_url alone).
        trimmed = base_url.rstrip("/")
        models_url = trimmed if trimmed.endswith("/models") else f"{trimmed}/models"
        target = await prepare_pinned_http_target(models_url, "openai_compatible")
        headers = dict(target.headers)
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"

        async with httpx.AsyncClient(
            timeout=10.0, verify=httpx_verify_setting()
        ) as client:
            # Try /models endpoint (standard OpenAI-compatible)
            response = await client.get(
                target.url,
                headers=headers,
                extensions=target.extensions,
            )

            if response.status_code == 200:
                data = response.json()
                models = data.get("data", [])
                model_count = len(models)

                if model_count > 0:
                    model_names = [m.get("id", "unknown") for m in models[:3]]
                    model_list = ", ".join(model_names)
                    if model_count > 3:
                        model_list += f" (+{model_count - 3} more)"
                    return (
                        True,
                        f"Connected. {model_count} models available: {model_list}",
                    )
                else:
                    return True, "Connected successfully (no models listed)"
            elif response.status_code == 401:
                return False, "Invalid API key"
            elif response.status_code == 403:
                return False, "API key lacks required permissions"
            else:
                return False, f"Server returned status {response.status_code}"

    except ValueError as e:
        return False, str(e)
    except httpx.ConnectError:
        return False, "Cannot connect to server. Check the URL is correct."
    except httpx.TimeoutException:
        return False, "Connection timed out. Check if server is accessible."
    except Exception as e:
        return False, f"Connection error: {str(e)[:100]}"


async def _test_anthropic_compatible_connection(
    base_url: str, api_key: Optional[str] = None
) -> Tuple[bool, str]:
    """Test Anthropic-compatible server connectivity."""
    try:
        normalized_base_url = normalize_anthropic_compatible_base_url(base_url)
        models_url = f"{normalized_base_url}/models"
        # Pin DNS at request time (DNS-rebinding TOCTOU), mirroring
        # _test_openai_compatible_connection.
        target = await prepare_pinned_http_target(models_url, "anthropic_compatible")
        headers = dict(target.headers)
        headers["anthropic-version"] = "2023-06-01"
        if api_key:
            headers["x-api-key"] = api_key

        async with httpx.AsyncClient(
            timeout=10.0, verify=httpx_verify_setting()
        ) as client:
            response = await client.get(
                target.url,
                headers=headers,
                extensions=target.extensions,
            )

            if response.status_code == 200:
                models = response.json().get("data", [])
                model_count = len(models)
                if model_count > 0:
                    model_names = [m.get("id", "unknown") for m in models[:3]]
                    model_list = ", ".join(model_names)
                    if model_count > 3:
                        model_list += f" (+{model_count - 3} more)"
                    return (
                        True,
                        f"Connected. {model_count} models available: {model_list}",
                    )
                return True, "Connected successfully (no models listed)"
            if response.status_code == 401:
                return False, "Invalid API key"
            if response.status_code == 403:
                return False, "API key lacks required permissions"
            if response.status_code in (404, 405):
                return True, (
                    f"Connected, but model listing is unsupported "
                    f"(status {response.status_code}); add models manually."
                )
            return False, f"Server returned status {response.status_code}"

    except ValueError as e:
        return False, str(e)
    except httpx.ConnectError:
        return False, "Cannot connect to server. Check the URL is correct."
    except httpx.TimeoutException:
        return False, "Connection timed out. Check if server is accessible."
    except Exception as e:
        return False, f"Connection error: {str(e)[:100]}"


# Default voices for TTS testing per provider
# ElevenLabs, Mistral and OpenRouter excluded: voices looked up dynamically via
# available_voices. OpenRouter's voices are model-specific (its default model,
# microsoft/mai-voice-2, uses Microsoft neural voice names like en-US-AvaNeural,
# not OpenAI's alloy/nova set), so a single hard-coded voice can't fit every
# OpenRouter TTS model — available_voices supplies a valid one for the default.
DEFAULT_TEST_VOICES = {
    "openai": "alloy",
    "azure": "alloy",
    "google": "Kore",
    "vertex": "Kore",
    "openai_compatible": "alloy",
    "deepgram": "aura-2-thalia-en",
    "xai": "eve",
    "gradium": "Bla6SbVMczYnOhfK",  # public catalog voice (Marlowe, en-US)
}


def _generate_test_wav() -> io.BytesIO:
    """Generate a minimal 0.5s silence WAV file in memory (16kHz, 16-bit mono)."""
    sample_rate = 16000
    num_samples = sample_rate // 2  # 0.5 seconds
    bits_per_sample = 16
    num_channels = 1
    byte_rate = sample_rate * num_channels * bits_per_sample // 8
    block_align = num_channels * bits_per_sample // 8
    data_size = num_samples * block_align

    buf = io.BytesIO()
    # RIFF header
    buf.write(b"RIFF")
    buf.write(struct.pack("<I", 36 + data_size))
    buf.write(b"WAVE")
    # fmt chunk
    buf.write(b"fmt ")
    buf.write(struct.pack("<I", 16))  # chunk size
    buf.write(struct.pack("<H", 1))  # PCM format
    buf.write(struct.pack("<H", num_channels))
    buf.write(struct.pack("<I", sample_rate))
    buf.write(struct.pack("<I", byte_rate))
    buf.write(struct.pack("<H", block_align))
    buf.write(struct.pack("<H", bits_per_sample))
    # data chunk
    buf.write(b"data")
    buf.write(struct.pack("<I", data_size))
    buf.write(b"\x00" * data_size)  # silence

    buf.seek(0)
    buf.name = "test.wav"
    return buf


# A short bundled clip of speech ("Hello there") used to validate STT models.
# Real speech (vs. silence) makes the test transcription non-empty, so a passing
# test visibly returns text instead of a blank result.
_TEST_SPEECH_PATH = os.path.join(os.path.dirname(__file__), "assets", "test_speech.mp3")


def _get_test_audio() -> io.BytesIO:
    """Return a short speech clip for STT testing, or silence as a fallback."""
    try:
        with open(_TEST_SPEECH_PATH, "rb") as f:
            buf = io.BytesIO(f.read())
        buf.name = "test_speech.mp3"
        buf.seek(0)
        return buf
    except OSError:
        # Fall back to a silent WAV if the bundled clip is missing
        return _generate_test_wav()


def _contains_http_status(error_msg: str, code: int) -> bool:
    """True when ``code`` appears as a standalone HTTP status, not as digits
    inside a model id date (e.g. ``claude-3-haiku-20240307`` contains ``403``).
    """
    return re.search(rf"(?<!\d){code}(?!\d)", error_msg) is not None


def _connection_failure_reason(error_msg: str) -> Optional[str]:
    """Classify whether an error means the provider is genuinely unreachable
    or the credentials are rejected.

    Returns a user-facing failure message for the only errors that actually
    disprove a working provider connection — bad key (401), insufficient
    permissions (403), and network/timeout failures. Returns None for
    anything the provider itself returned *after* authenticating (a missing
    or retired model, an unsupported request, a rate limit): reaching the
    model layer at all proves the credentials and endpoint work, so those
    are not connection failures. This is what keeps a retired test model
    (see #970) from being misreported as a broken provider connection.
    """
    lower = error_msg.lower()

    if _contains_http_status(error_msg, 401) or "unauthorized" in lower:
        return "Invalid API key"
    if _contains_http_status(error_msg, 403) or "forbidden" in lower:
        return "API key lacks required permissions"
    if "timeout" in lower or "timed out" in lower:
        return "Connection timed out - check network/endpoint"
    if (
        "connection" in lower
        or "network" in lower
        or "getaddrinfo" in lower
        or "name resolution" in lower
        or "failed to establish" in lower
    ):
        return "Connection error - check network/endpoint"
    return None


def _is_rate_limit(error_msg: str) -> bool:
    """True if the error is a throttling/quota response. Being rate-limited
    proves the request authenticated, so callers treat this as connection-OK.
    Covers the common phrasings across providers (429, quota, resource
    exhausted) rather than just the literal words "rate limit"."""
    lower = error_msg.lower()
    return (
        ("rate" in lower and "limit" in lower)
        or _contains_http_status(error_msg, 429)
        or "quota" in lower
        or "resource has been exhausted" in lower
        or "resource exhausted" in lower
    )


def _normalize_error_message(error_msg: str) -> Tuple[bool, str]:
    """Normalize common error patterns into user-friendly messages.

    Used by the *individual model* test, where the user is validating one
    specific registered model — so a missing model IS a failure (unlike the
    provider-level test, which only cares that the credentials work).
    """
    reason = _connection_failure_reason(error_msg)
    if reason:
        return False, reason

    if _is_rate_limit(error_msg):
        return True, "Rate limited - but connection works"
    lower = error_msg.lower()
    if ("not found" in lower or "not_found" in lower) and "model" in lower:
        return False, "Model not found on this provider"

    return False, error_msg


# Substrings that indicate the provider answered but the *test model* is
# missing/retired/unsupported - proof the credentials and endpoint work.
# Only consulted for fixed-endpoint API-key providers (URL-based providers
# are tested via their own handlers), so a "not found" here is about the
# model, never a user-supplied base URL.
_MODEL_UNAVAILABLE_MARKERS = (
    "not found",
    "not_found",
    "not supported",
    "does not exist",
    "deprecated",
    "unavailable",
    "no longer available",
)


async def _test_gradium_connection(
    api_key: Optional[str], base_url: Optional[str] = None
) -> Tuple[bool, str]:
    """Check a Gradium API key against the REST API (no credits spent)."""
    from open_notebook.ai.gradium import api_root

    if not api_key:
        return False, "No API key configured"
    try:
        url = f"{api_root(base_url)}/usages/credits"
        target = await prepare_pinned_http_target(url, "gradium")
        headers = dict(target.headers)
        headers["x-api-key"] = api_key
        async with httpx.AsyncClient(
            timeout=10.0, verify=httpx_verify_setting()
        ) as client:
            response = await client.get(
                target.url, headers=headers, extensions=target.extensions
            )
        if response.status_code == 200:
            return True, "Connection successful"
        if response.status_code in (401, 403):
            return False, "Invalid API key"
        return False, f"Server returned status {response.status_code}"
    except ValueError as e:
        return False, str(e)
    except httpx.ConnectError:
        return False, "Cannot connect to server. Check the URL is correct."
    except httpx.TimeoutException:
        return False, "Connection timed out. Check if server is accessible."
    except Exception as e:
        return False, f"Connection error: {str(e)[:100]}"


_FULL_DUPLEX_TEST_TIMEOUT_S = 90.0


async def _test_gradium_full_duplex(esp_model, model_name: str) -> Tuple[bool, str]:
    """Voice a two-line dialogue: proves access to Full-Duplex TTS,
    which single-voice speech does not exercise."""
    from esperanto.providers.tts.gradium import GradiumTextToSpeechModel

    from open_notebook.ai.gradium import TEST_DIALOGUE_VOICE_IDS

    if not isinstance(esp_model, GradiumTextToSpeechModel):
        return False, "Model type mismatch: expected a Gradium text-to-speech model"
    try:
        # A request handler waits on this: bound it end to end, whatever the
        # server sends.
        response = await asyncio.wait_for(
            esp_model.agenerate_multi_speaker_speech(
                # Full-Duplex TTS needs two speakers at least.
                "S0: Hello from Open Notebook.\nS1: Hi there.",
                [
                    {"speaker": f"S{i}", "voice": voice}
                    for i, voice in enumerate(TEST_DIALOGUE_VOICE_IDS)
                ],
                model_name=model_name,
                idle_timeout=30,
                # Two short lines: anything near this long means a broken endpoint.
                max_audio_seconds=15,
                capacity_retries=0,
            ),
            timeout=_FULL_DUPLEX_TEST_TIMEOUT_S,
        )
    except asyncio.TimeoutError:
        return False, f"No answer within {_FULL_DUPLEX_TEST_TIMEOUT_S:.0f}s"
    return True, f"Audio generated: {len(response.audio_data)} bytes"


def classify_provider_test_error(error_msg: str) -> Tuple[bool, str]:
    """Classify a provider connection-test exception into (success, message).

    The provider test only asks "do these credentials reach a working
    provider?" - so the sole real failures are a rejected key (401),
    insufficient permissions (403), and an unreachable endpoint. Anything
    the provider returned after authenticating - a rate limit, or a
    missing/retired/unsupported test model - still proves the connection
    works, so it's reported as success. This is the durable half of the
    #970 fix: even if the hard-coded test model is retired, a valid key is
    never misreported as a broken connection.
    """
    reason = _connection_failure_reason(error_msg)
    if reason:
        return False, reason

    if _is_rate_limit(error_msg):
        return True, "Rate limited - but connection works"
    lower = error_msg.lower()
    if any(marker in lower for marker in _MODEL_UNAVAILABLE_MARKERS):
        return True, "API key valid (test model unavailable)"

    truncated = error_msg[:100] + "..." if len(error_msg) > 100 else error_msg
    return False, f"Error: {truncated}"


async def test_individual_model(model) -> Tuple[bool, str]:
    """
    Test a specific model configuration end-to-end by making a real API call.

    Args:
        model: A Model instance (from open_notebook.ai.models)

    Returns:
        Tuple of (success: bool, message: str)
    """
    from open_notebook.ai.models import ModelManager

    try:
        manager = ModelManager()
        esp_model = await manager.get_model(model.id)

        if esp_model is None:
            return False, "Could not create model instance"

        if model.type == "language":
            if not isinstance(esp_model, LanguageModel):
                return (
                    False,
                    f"Model type mismatch: expected a language model, got {type(esp_model).__name__}",
                )
            response = await esp_model.achat_complete(
                messages=[{"role": "user", "content": "Hi!"}]
            )
            if not isinstance(response, ChatCompletion):
                # Non-streaming call; a streaming response would be a bug upstream.
                return True, "Connection successful (streaming response)"
            text = response.content[:100] if response.content else "(empty response)"
            return True, f"Response: {text}"

        elif model.type == "embedding":
            if not isinstance(esp_model, EmbeddingModel):
                return (
                    False,
                    f"Model type mismatch: expected an embedding model, got {type(esp_model).__name__}",
                )
            result = await esp_model.aembed(["This is a test."])
            if result and len(result) > 0:
                dims = len(result[0])
                return True, f"Embedding dimensions: {dims}"
            return True, "Embedding successful"

        elif model.type == "text_to_speech":
            if not isinstance(esp_model, TextToSpeechModel):
                return (
                    False,
                    f"Model type mismatch: expected a text-to-speech model, got {type(esp_model).__name__}",
                )
            from open_notebook.ai.gradium import is_full_duplex

            if is_full_duplex(model.provider, model.name):
                return await _test_gradium_full_duplex(esp_model, model.name)

            # For ElevenLabs, look up first available voice (API uses voice_id, not name)
            voice = DEFAULT_TEST_VOICES.get(model.provider)
            if not voice and hasattr(esp_model, "available_voices"):
                try:
                    voices = esp_model.available_voices
                    if voices:
                        voice = next(iter(voices.keys()))
                except Exception:
                    pass
            if not voice:
                voice = "alloy"  # fallback

            audio = await esp_model.agenerate_speech(
                text="Hello from Open Notebook", voice=voice
            )
            if audio and hasattr(audio, "content"):
                size = len(audio.content)
                return True, f"Audio generated: {size} bytes"
            return True, "Speech generation successful"

        elif model.type == "speech_to_text":
            if not isinstance(esp_model, SpeechToTextModel):
                return (
                    False,
                    f"Model type mismatch: expected a speech-to-text model, got {type(esp_model).__name__}",
                )
            audio_file = _get_test_audio()
            transcription = await esp_model.atranscribe(
                audio_file=audio_file, language="en"
            )
            text = (
                str(transcription.text).strip()
                if hasattr(transcription, "text")
                else str(transcription).strip()
            )
            if not text:
                return (
                    True,
                    "Connection successful (test clip produced no transcription)",
                )
            return True, f"Transcription: {text[:100]}"

        else:
            return False, f"Unsupported model type: {model.type}"

    except Exception as e:
        if model.provider == "vertex" and _is_vertex_credentials_file_error(e):
            logger.debug(f"Vertex credentials file error for model {model.id}: {e}")
            return False, "Invalid or inaccessible credentials file"

        error_msg = str(e)
        success, normalized = _normalize_error_message(error_msg)
        if success:
            return True, normalized
        logger.debug(f"Test individual model error for {model.id}: {e}")
        return False, normalized
