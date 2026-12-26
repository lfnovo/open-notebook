"""
Open Notebook's side of the Gradium provider.

Esperanto implements Gradium (speech-to-text, one-voice text-to-speech and
multi-speaker dialogue). This module holds what is specific to how Open
Notebook uses it: which model voices a whole podcast, base-URL rules, the
key/URL pairing, and escaping the LLM-written transcript.
"""

import ipaddress
import os
from typing import Any, Dict, Mapping, Optional, Tuple
from urllib.parse import urlsplit, urlunsplit

from open_notebook.domain.credential import Credential
from open_notebook.exceptions import ConfigurationError
from open_notebook.utils.url_validation import is_blocked_address, validate_url

PROVIDER_NAME = "gradium"
DEFAULT_BASE_URL = "https://api.gradium.ai/api"
FULL_DUPLEX_MODEL = "full-duplex-tts"
# Public catalog voices (Marlowe and Harper, en-US), used by the model
# connection tests: one voice for one-voice speech, both for Full-Duplex TTS.
TEST_VOICE_ID = "Bla6SbVMczYnOhfK"
TEST_DIALOGUE_VOICE_IDS = (TEST_VOICE_ID, "4SZHfMpw-p46Ywgs")

# Speakers Full-Duplex TTS serves: a conversation of two or three. Esperanto
# refuses other counts too (Gradium itself makes up a second voice for a
# single one), but checking up front avoids spending the outline and
# transcript LLM calls on an episode that cannot be voiced.
MIN_SPEAKERS = 2
MAX_SPEAKERS = 3

# Characters Gradium parses as script markup (backchannels, emotion tags,
# emphasis). A malformed control ends the session, so text we did not write
# (the transcript is LLM output) must not carry them.
_MARKUP_ESCAPES = str.maketrans({"[": "(", "]": ")", "*": None})


def is_full_duplex(provider: str, model_name: str) -> bool:
    """Whether this voice model renders a whole dialogue in one session."""
    return provider == PROVIDER_NAME and model_name == FULL_DUPLEX_MODEL


def _is_local_host(host: str) -> bool:
    if host == "localhost":
        return True
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        return False
    # is_private also covers link-local and metadata addresses (169.254.x.x,
    # its IPv4-mapped form, fd00:ec2::254): those are never "local".
    if is_blocked_address(address):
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


async def resolve_gradium_config(config: Mapping[str, Any]) -> Dict[str, Any]:
    """The config to build any Gradium model with, right before use.

    The API key and base URL come as a pair (``connection_settings``), the
    base URL is normalized to the API root (a bare regional host gets
    ``/api``) and re-validated now, not only when the credential was saved
    (DNS may have changed). Other config keys are kept.

    Raises:
        ConfigurationError: no API key, or an unusable base URL.
    """
    api_key, base_url = await connection_settings(config)
    try:
        root = api_root(base_url)
        await validate_url(root, PROVIDER_NAME)
    except ValueError as e:
        raise ConfigurationError(f"Gradium base URL: {e}") from e
    extra = {k: v for k, v in config.items() if k not in ("api_key", "base_url")}
    return {**extra, "api_key": api_key, "base_url": root}


def model_type_problem(name: str, model_type: str) -> Optional[str]:
    """Why a Gradium model can't be registered with this type, or None.

    Credential discovery lists names without types, so Full-Duplex TTS
    could otherwise be registered as speech-to-text."""
    if model_type not in ("text_to_speech", "speech_to_text"):
        return "Gradium models are text-to-speech or speech-to-text"
    if name == FULL_DUPLEX_MODEL and model_type != "text_to_speech":
        return f"{FULL_DUPLEX_MODEL} is a text-to-speech model"
    return None


def sanitize_text(text: str) -> str:
    """Neutralize Gradium script markup and collapse whitespace (newlines
    included: one dialogue turn is one line)."""
    return " ".join(text.translate(_MARKUP_ESCAPES).split())
