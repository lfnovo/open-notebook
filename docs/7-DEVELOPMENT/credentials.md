# Credential System

How Open Notebook stores, encrypts and provisions AI provider credentials — from the settings UI down to Esperanto model instantiation. This is the single reference for the subsystem; the frontend and backend halves are documented together on purpose.

## Overview

Users can configure provider credentials through the UI instead of environment variables. Keys are stored as individual `Credential` records in SurrealDB, encrypted with Fernet, and resolved at model-provisioning time with a database-first, environment-variable-fallback strategy.

```
Manage → Models ──► /api/credentials ──► Credential record (encrypted, SurrealDB)
                                          │
                Model record ──credential─┘        (preferred: direct link)
                     │
        ModelManager.get_model()
                     │
        credential.to_esperanto_config()  ──►  Esperanto AIFactory
                     │
        (no linked credential?)
                     └──► key_provider.provision_provider_keys()  ──►  env vars ──► Esperanto
```

## The `Credential` domain model (`open_notebook/domain/credential.py`)

- One record per credential (e.g. "My OpenAI Key", "Work Anthropic") — multiple credentials per provider are supported.
- Fields: `name`, `provider`, `modalities`, `api_key` (Pydantic `SecretStr`, masked in logs), plus provider-specific config (`base_url`, `endpoint`, `api_version`, mode-specific endpoints, `project`, `location`, `credentials_path`).
- `api_key` is encrypted with `encrypt_value()` before save and decrypted on read (`get()` / `get_all()` are overridden). New values use the versioned PBKDF2 format (`pbkdf2v1:` marker); legacy values keep decrypting. Encryption requires `OPEN_NOTEBOOK_ENCRYPTION_KEY` (see [content-processing.md](content-processing.md#encryption) for the encryption utility itself).
- `to_esperanto_config()` builds the config dict passed to Esperanto's `AIFactory.create_*`.
- `provider_config.py` still exists only to migrate legacy `ProviderConfig` records.

## Provisioning: two paths

1. **Credential-linked model (preferred).** A `Model` record has a `credential` field pointing at a Credential. `ModelManager.get_model()` calls `credential.to_esperanto_config()` and passes the config directly — no env var mutation, multiple credentials per provider work naturally.
2. **Env-var fallback (`open_notebook/ai/key_provider.py`).** When a model has no linked credential, `provision_provider_keys(provider)` copies DB-stored keys into `os.environ` so Esperanto can read them; pre-existing env vars are left untouched when no DB config exists. The `PROVIDER_CONFIG` map in `key_provider.py` defines the env-var ↔ config-field mapping for simple providers; multi-field providers (Vertex, Azure, OpenAI-compatible) are handled by the dedicated `_provision_vertex()` / `_provision_azure()` / `_provision_openai_compatible()` functions.

## The API surface (`api/routers/credentials.py`)

CRUD plus lifecycle operations: `POST /credentials/{id}/test` (connection check), `/discover` (list available models), `/register-models` (create Model records from discovery), and three migration endpoints (`/migrate-from-env`, `/migrate-from-provider-config`, `/migrate-encryption`). Swagger at `/docs` documents the shapes.

**Supported providers (25)** are defined once in the provider registry (`open_notebook/ai/provider_registry.py` `PROVIDERS`) — env vars, modalities, test models, discovery URLs and docs links all live there, and `connection_tester.TEST_MODELS`, `credentials_service.PROVIDER_ENV_CONFIG`/`PROVIDER_MODALITIES` and `model_discovery.OPENAI_COMPAT_PROVIDERS` are derived from it. `GET /api/providers` exposes the registry to clients — the frontend fetches it at runtime (`useProviders()` in `frontend/src/lib/hooks/use-providers.ts`) and renders providers in response order (the registry declaration order). Some copies are still hand-maintained (the `SupportedProvider` Literal in `api/models.py`, `PROVIDER_CONFIG` in `open_notebook/ai/key_provider.py`, the `env_var_map` in `api/routers/models.py`, and the discovery functions in `open_notebook/ai/model_discovery.py`). Tests catch a missing Literal entry or discovery entry; nothing catches a missing `PROVIDER_CONFIG` or `env_var_map` entry. The full list of edits is in the [Add an AI provider](change-playbooks.md#playbook-add-an-ai-provider) playbook. Providers by setup shape:

- Simple API key: openai, anthropic, google, groq, mistral, deepseek, xai, openrouter, dashscope, minimax, novita, siliconflow, zai, ppq, cohere, voyage, elevenlabs, deepgram, gradium (siliconflow, zai and gradium also accept an optional `*_BASE_URL` endpoint override; gradium is not an Esperanto provider, so its connection test and discovery are bespoke, see [ADR-0XX](decisions/ADR-0XX-gradium-multistream-client.md))
- URL-based: ollama, omlx
- Multi-field: azure, vertex, openai_compatible, anthropic_compatible

**Security properties**:

- API key values are never returned by any endpoint — only metadata (`has_api_key`, counts).
- Every URL field passes `validate_url()` (SSRF protection); private IPs/localhost are allowed by design for self-hosted services (Ollama, LM Studio). Hostname resolution runs in `asyncio.to_thread` to avoid blocking the event loop.
- Connection testing of Vertex credentials collapses "file missing / not JSON / wrong shape" errors into one generic message so the tester can't be used as a filesystem oracle.

## Connection testing (`open_notebook/ai/connection_tester.py`)

`test_provider_connection()` makes a minimal API call using the cheapest model per provider (`TEST_MODELS` map). URL-based providers get a server ping instead (`/api/tags` for Ollama, `/models` for OpenAI-compatible). Error messages are normalized for the UI: 401 → "Invalid API key", rate-limit → success ("connection works"), model-not-found → success ("key valid").

## Frontend half

- `src/lib/api/credentials.ts` — typed client mirroring the endpoints above. The `Credential` interface never carries the key value, only `has_api_key`.
- `src/lib/hooks/use-credentials.ts` — TanStack Query hooks (`useCredentials`, `useCreateCredential`, `useTestCredential`, …) with toast feedback. Mutations invalidate `CREDENTIAL_QUERY_KEYS.all` + provider/model keys; test results are kept in local state, not the query cache.

## Migration paths

The three migration endpoints are idempotent and return summaries (`migrated` / `skipped` / `errors`):

- **From env vars**: creates Credential records for providers whose env vars are set.
- **From legacy ProviderConfig**: converts old singleton records into individual Credentials.
- **Encryption-scheme (`/migrate-encryption`)**: rewrites stored `api_key` values (Credential rows plus nested `provider_configs` entries) into the versioned PBKDF2 format. Reads raw rows, writes back only on successful decrypt, runs as a single-admin operation, and is safe to re-run.
