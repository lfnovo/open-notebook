# Architecture

How the pieces fit today, and what a change in one reaches. The reasons are in [`decisions/`](decisions/INDEX.md), one rule per file; an active decision wins over this page.

## Processes

```
Browser -> Next.js (3000 in dev, 8502 in the image) -> /api/* -> FastAPI (5055) -> SurrealDB (8000)
                                                                     | submits        ^
                                                                     v                | reads jobs
                                                                 job queue  <----  worker
```

| Process | Owns |
|---|---|
| Interface (`frontend/`) | Presentation. It talks only to the API ([D-003](decisions/D-003-interface-is-one-client.md)) |
| API (`api/`) | Requests, validation, chat and Ask. Runs pending migrations when it starts |
| Worker (`commands/`) | Everything long: processing sources, embedding, insights, podcasts ([D-004](decisions/D-004-long-work-in-background.md)). Without it, jobs wait in silence |
| SurrealDB | Documents, relations, search, jobs ([D-001](decisions/D-001-one-database-service.md)) |

`open_notebook/` is the core that the API and the worker share. A request passes CORS, the size limit and the password before it reaches a router.

Outside the database, under `data/`: uploads, podcast audio, and **the messages of every chat**, in a SQLite file that LangGraph writes. `chat_session` in the database holds the rest: the title, the model picked for the session and the links.

## Data

The migrations are the schema. Notebooks, sources, notes and chats are linked by edges (`reference`, `artifact`, `refers_to`), not by fields, so a source can be in several notebooks. Search is two database functions, by words and by meaning.

- Saving a note embeds it. Saving a source does not: that is a separate request.
- The default models are one record, read again on every call, so a change applies at once.
- An episode keeps a copy of its profiles: editing a profile does not change it.

## Calling a model

1. The code asks for a kind of model (chat, transformation, embedding…), or passes the one the user picked. Content too large for it goes to the large-context model.
2. The model's credential gives the key and the address. Without one, the environment does.
3. [Esperanto](https://github.com/lfnovo/esperanto) builds the client, and LangChain runs it in the graphs. Nothing here calls a provider's SDK ([D-002](decisions/D-002-platform-support-in-libraries.md)).
4. A failure is translated once, by `classify_error()`, into a typed error with a message the user can read. Reasoning is removed from the answer with `clean_thinking_content()`.

Podcasts resolve their models on their own, before calling Podcast Creator, so a change in steps 1 and 2 has to be made there too.

## Errors

A typed error from anywhere becomes its status code in one place, `api/main.py`. A router that catches everything lets typed errors through first, or they all become 500. A job ends on an error listed in `stop_on`, or on one it catches and returns as a failure. Where retries are on, any other is tried again, so a job has to be safe to run twice. Messages reach the screen: no queries, paths or stack traces in them.

## Chat turns

A turn has the same history streamed or not ([D-015](decisions/D-015-streamed-turn-same-history.md)). The notebook chat and the source chat are two graphs, two routers and two hooks that should behave as one, and do not share everything:

- Only one turn of a session runs at a time. The lock is in memory, so it holds for one API process.
- A stream sends something regularly while it waits, for the model or for the lock, or proxies drop it.
- The notebook chat runs asynchronously. It stores the question before generating and how the turn ended after, and stopping it stops the provider. The source chat still uses a synchronous node and its own event loop, so stopping it does not stop the provider: do not copy that into a new graph.
- Reasoning is filtered out while it streams by a heuristic, so some may show for a moment. The final event replaces the text.

## Interface

Pages use hooks, hooks use the modules in `src/lib/api/`, and those use one client, which adds the password. Data from the server lives in TanStack Query and is invalidated broadly on purpose; Zustand holds only what is local, and has to be hydrated before it is read. A failed read is tried again, except a 404; a write never is.

## What your change reaches

| You change | Look at |
|---|---|
| Notebook chat | Source chat, and the other way round: graph, router, hook, page |
| Adding a source | Its three ways in (form, file, JSON), and both endings: in the background and waiting for the result |
| A route that takes an id | The other methods of the path, and the same id in the body of other routes |
| Search | Ask, by words, by meaning, and limited to notebooks |
| Text with citations | Chat, Ask, note preview, note card, insights |
| A provider | The registry and the copies in the [playbook](docs/7-DEVELOPMENT/change-playbooks.md#playbook-add-an-ai-provider) |
| A prompt variable | Every caller of the template. The podcast templates replace the ones in Podcast Creator |
| A column, list or dialog | Its sibling (sources and notes, episodes and speakers), the empty state, narrow screens |

## More on each part

[Credentials and providers](docs/7-DEVELOPMENT/credentials.md) · [Content and embeddings](docs/7-DEVELOPMENT/content-processing.md) · [Podcasts](docs/7-DEVELOPMENT/podcasts.md) · [Prompts](docs/7-DEVELOPMENT/prompts.md) · [Interface](docs/7-DEVELOPMENT/frontend.md) · [API](docs/7-DEVELOPMENT/api-reference.md) · [Security](docs/7-DEVELOPMENT/security.md) · [Tests](docs/7-DEVELOPMENT/testing.md)
