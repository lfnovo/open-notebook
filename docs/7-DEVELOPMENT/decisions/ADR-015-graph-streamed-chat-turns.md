# ADR-015: Chat turns stream from inside the graph, over an async bridge to the SQLite checkpointer

- **Status**: Accepted
- **Date**: 2026-11
- **Related**: #1412, #1639, #1332, [architecture.md](../architecture.md)

## Context

Notebook-chat answers reached the client in one piece at the end of the turn. Streaming them token by token, with a Stop that closes the provider request, was blocked twice. The chat node was synchronous on a sync-only `SqliteSaver`, so `graph.astream()` raised `NotImplementedError` at the first checkpoint call. And `provision_langchain_model()` left `streaming` unset, which Esperanto passes on as an explicit `streaming=False`, so `astream()` fell back to a single chunk. A first draft streamed the model from the router and wrote checkpoints by hand, duplicating the node's prompt, error classification and persistence.

## Decision

Generation stays in the chat graph. The streaming endpoint consumes `graph.astream(..., stream_mode="messages")` and forwards the node's deltas.

- The node is `async`, provisions with `streaming=True` and awaits `ainvoke`, so cancelling the stream closes the provider request.
- `HybridSqliteSaver` (`open_notebook/utils/checkpointing.py`) subclasses `SqliteSaver` and runs the sync counterpart of each async method on a worker thread. The existing connection, the checkpoint file and the sync callers are unchanged.
- The question is checkpointed before generation and only then echoed as `user_message`. A turn that ends early is settled by `settle_turn_end` (`open_notebook/utils/graph_utils.py`) after the generation task has stopped: a stop or timeout keeps the question and any partial answer; a failure drops the question so a retry does not stack it.
- Turns on one session are serialized by a per-session lock (`api/routers/_chat_shared.py`), held from snapshot to settlement.
- `ThinkingFilter` (`api/routers/_sse.py`) strips `<think>` blocks from the token stream across chunk boundaries.

## Alternatives considered

- **Stream the model from the router** (the first draft): duplicates the node and drifts as the graph grows.
- **`AsyncSqliteSaver` with `aiosqlite`**: needs a second, async connection to the same file while the sync one stays in use.
- **Poll the checkpoint until the answer appears**: no tokens while generating.
- **A per-turn cancel endpoint**: more API surface, and slower to cancel during prefill than closing the stream.

## Consequences

- A completed streamed turn leaves the same history as `/api/chat/execute`, which keeps working and runs the same graph with `ainvoke`.
- A disconnect is detected by polling `request.is_disconnected()` every second, independent of token flow. After a Stop, the client refetches the thread until the stopped turn is persisted.
- The thinking filter is heuristic: a tagless preamble longer than 400 characters is shown before it is recognised, and the `complete` event replaces it with the cleaned answer.
- The turn lock lives in process memory. It is correct for the single-worker image, not across several API workers.
- The source-chat graph still uses the sync-node workaround. When it is converted (#1332), it should reuse `HybridSqliteSaver`.
