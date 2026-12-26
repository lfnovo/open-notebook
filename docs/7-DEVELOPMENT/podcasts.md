# Podcast Subsystem

How podcast generation is modeled and executed: the two-tier profile system, the model-registry references, and the deliberate no-auto-retry policy.

## Two-tier profile system (`open_notebook/podcasts/models.py`)

- **SpeakerProfile** — voice configuration: a `voice_model` (`record<model>` reference for TTS) plus 1–4 speakers (name, voice_id, backstory, personality). Individual speakers can override the profile's `voice_model`.
- **EpisodeProfile** — generation settings: `outline_llm` / `transcript_llm` (`record<model>` references), `language` (BCP 47, e.g. `pt-BR`), segment count (3–20), briefing template. It references a SpeakerProfile by name.
- **PodcastEpisode** — a generated episode. Links content, profiles and the async job (`command` field → surreal-commands RecordID).

## Model registry references, not strings

Profile fields reference `Model` records instead of raw provider/model strings. At generation time `_resolve_model_config(model_id)` loads the Model, resolves its linked credential (or falls back to `provision_provider_keys()`), and returns `(provider, model_name, config)` for podcast-creator.

The legacy string fields (`tts_provider`, `outline_provider`, …) that predated the registry were dropped by SQL migration 22 (#1107). The migration best-effort maps any still-unresolved profile to an existing `model` record (provider + name + type) before dropping the columns; profiles with no matching record stay unresolved — the UI already flags them as needing model selection and the user re-picks once. The old startup data migration (`open_notebook/podcasts/migration.py`) is gone.

## Profile snapshots

`PodcastEpisode` stores `episode_profile` and `speaker_profile` as **dicts (snapshots)**, not references. Editing a profile never retroactively changes past episodes — that's intentional. Corollary: deleting a profile does not cascade to episodes.

## Prompt templates shadow podcast-creator's

`prompts/podcast/{outline,transcript}.jinja` are **not** just this app's copies of the library's prompts — they replace them. podcast-creator resolves templates as inline config → `prompts_dir` config → `Path.cwd()/prompts/podcast/<name>.jinja` → its own package resources, and this app configures only profiles, so the working directory wins and the bundled prompts are never read.

Consequences to keep in mind when touching these files:

- Library prompt improvements are invisible here. The `{{ language }}` block was lost exactly this way, which made `EpisodeProfile.language` silently do nothing (#1238). `tests/test_podcast_prompt_templates.py` fails when a variable the bundled template uses is missing from the app's copy.
- The variables available are whatever `podcast_creator.nodes` passes: the transcript template gets `speaker_names`, the outline template does **not**.
- Never show the model a fill-in skeleton it can return verbatim. Placeholders (`...`, `[like this]`, `<like this>`) are banned explicitly — a copied `"speaker": "..."` used to abort the whole episode on podcast-creator's speaker-name validation, discarding the segments already generated. The two examples differ: the **transcript** one carries the episode's real speaker names (serialized with `tojson`, so a name containing a quote can't break the example) plus fully written sample dialogue, while the **outline** one has fixed sample segment values — `speaker_names` isn't passed to that template and it has no dialogue. Both are labelled as excerpts (two entries; one for a solo transcript) and restate the required `turns` / `num_segments` count, so each entry's shape is valid to reuse while the excerpt itself can't pass as a complete answer (an outline needs at least three segments). **A sample can only be hard-coded English, so none is rendered when the episode profile sets a non-English `language`** — the structure is stated in prose there, and the schema still reaches the model through `format_instructions`.

## Job lifecycle and the retry policy

Generation runs as a `generate_podcast_command` job on the surreal-commands worker:

- The command resolves model configs and credentials for **all** profiles before invoking podcast-creator, and validates that `outline_llm`, `transcript_llm` and `voice_model` are set.
- **`max_attempts: 1` — no automatic retries.** A mid-generation retry would create duplicate episode records (records are created during execution). Failed episodes are marked `failed` with an error message; retry is explicitly user-initiated via `POST /podcasts/episodes/{id}/retry`.
- Status tracking: `get_job_status()` / `get_job_detail()` query surreal-commands and return `"unknown"` on failure rather than raising. Listing endpoints use the batched `get_job_details_for_commands()` so N episodes cost one status query, not N.
- TTS failures fall back to silent audio rather than failing the episode (per-turn path only; see below).

## Gradium Full-Duplex TTS path (`open_notebook/podcasts/full_duplex.py`)

When the resolved voice model is Gradium's `full-duplex-tts` (`is_full_duplex()`), the command calls `create_full_duplex_podcast()` instead of podcast-creator's `create_podcast()` ([PDR-0XX](decisions/PDR-0XX-gradium-full-duplex-podcasts.md), [ADR-0XX](decisions/ADR-0XX-gradium-full-duplex-podcast-audio.md)):

- Outline and transcript come from podcast-creator's own nodes (`podcast_creator.nodes`), fed from the same `configure()`d episode and speaker profiles, so prompts, `max_tokens`, `language` and speaker-name validation behave identically.
- The whole transcript is voiced in **one** Esperanto call, `agenerate_multi_speaker_speech` (one Full-Duplex TTS session). Speakers are labelled `S0`, `S1`, … in profile order (names may contain the `:` separator), with their `voice_id`s in the same order. Esperanto returns WAV, encoded to MP3 with podcast-creator's encoder settings at the same `audio/<episode>.mp3` path.
- `check_voice_models()` runs before any LLM call: 2 or 3 speakers, and no per-speaker voice model other than the profile's. The voice model is resolved before that, and every Gradium model (Full-Duplex TTS, one voice, speech-to-text) is built from `resolve_gradium_config()`: the API key and base URL as one pair (linked credential, else the provider's default credential, else `GRADIUM_API_KEY`/`GRADIUM_BASE_URL` when no Gradium credential exists; the environment written by `provision_provider_keys()` is never read back), the base URL normalized to the API root and re-validated right before use. The speaker-profile router applies the speaker rules on save when the profile selects Full-Duplex TTS itself (`full_duplex_profile_problem()`).
- A session error fails the episode; there is no silent-audio fallback. `create_full_duplex_podcast()` reports it in-band (`"ERROR: ..."` in `final_output_file_path`, as podcast-creator does), so the command saves the outline and transcript first. Esperanto retries only Gradium's capacity error, with backoff.
- `audio_gap_ms` is ignored. Transcript text is stripped of `[`, `]` and `*`, which the worker parses as backchannel, emotion and emphasis markup; a malformed control would end the session.
