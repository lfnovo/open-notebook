# Frontend Architecture

How the Next.js app is layered and how data flows through it. Normative rules (commands, i18n, gotchas) live in [`frontend/AGENTS.md`](../../frontend/AGENTS.md); this page is the mental model.

## Layers

```
Pages (src/app/, App Router) → Feature components (src/components/) → Hooks (src/lib/hooks/)
                                                                          ↓
                              Stores (src/lib/stores/) → API modules (src/lib/api/) → Backend
```

- **Pages** — route endpoints. Router groups `(auth)` / `(dashboard)` organize routes without affecting URLs. Pages call hooks and render components.
- **Components** — feature folders (`source/`, `notebooks/`, `podcasts/`, …) own page-level state (loading, error); `components/ui/` are stateless Radix UI wrappers styled with Tailwind + CVA.
- **Hooks** (`src/lib/hooks/`) — TanStack Query wrappers. Query hooks return `{ data, isLoading, error, refetch }`; mutation hooks invalidate caches and toast. Complex hooks (`useNotebookChat`, `useAsk`) add session management, context building, SSE streaming.
- **Stores** (`src/lib/stores/`) — Zustand for auth and modal state; `persist` middleware syncs to localStorage (auth token under `auth-storage`).
- **API modules** (`src/lib/api/`) — namespaced typed clients (`sourcesApi.list()`, …) over a single axios instance with auth/FormData/401 interceptors.

Provider tree in `app/layout.tsx` (outermost → innermost): ErrorBoundary → ThemeProvider → QueryProvider → I18nProvider → ConnectionGuard → Toaster.

## Flow walkthrough: notebook chat

1. `notebooks/[id]/page.tsx` passes `notebookId` to `ChatColumn`.
2. `useNotebookChat()` queries sessions, manages message state, returns `{ messages, sendMessage(), stopStreaming(), setModelOverride() }`.
3. On send: `buildContext()` assembles selected sources/notes (token/char counts), calls `chatApi.sendMessageStream()`, and applies an **optimistic update**: the question is added locally and a bubble is appended on the first token. On a failed send the optimistic message is removed and the composer gets the typed text back; a stopped turn keeps its partial answer and resyncs from the server once the cancellation has been persisted. While a turn is in flight, a session refetch doesn't replace the message list, and `ChatPanel` disables the **Sessions** button so the session can't change mid-reply.
4. `token` events append to the in-flight bubble; `complete` replaces it with the cleaned, checkpointed answer, then the thread is refetched into the TanStack Query cache. Related source/note mutations elsewhere invalidate broadly so stale UI refreshes.
5. Model override before a session exists is stored as pending and applied on session creation.

## Flow walkthrough: file upload

1. `SourceDialog` collects the file; `useFileUpload` builds FormData — nested JSON fields are stringified.
2. The client interceptor deletes the Content-Type header so the browser sets the multipart boundary.
3. On success, `queryClient.invalidateQueries(['sources'])` refetches lists; `useSourceStatus` polls every 2s while the source is processing.

## Citations

`src/lib/utils/remark-citations.ts` turns `[source:id]`, `[note:id]` and `[source_insight:id]` (also `insight:`) into links, on the text nodes of the parsed markdown only. The editor preview always registers it. `MarkdownRenderer` does it only when it gets `onReferenceClick`, which decides what a click does: without it the text is shown as it is, as a source's own text needs. Plain text uses `compactReferenceMarkers()`. The numbered citations of the chat and the links of Ask still rewrite the string before parsing, because the numbering belongs to the whole document, and so they also convert a marker written as code ([D-016](../../decisions/D-016-one-citation-syntax.md)).

## Language and direction

`I18nProvider` sets `html.lang`, `html.dir` and the Radix direction from the language i18next resolved, and renders nothing until it knows it. A small inline script in the root layout does the same before hydration. That script embeds `resolveLanguage` and `languageToDirection` (`src/lib/language-resolution.ts`) by source, so both must stay self-contained, and `language-script.test.ts` keeps them in step ([D-017](../../decisions/D-017-language-sets-direction.md)).

## Theme

`src/app/globals.css` holds the tokens in layers: raw palette, then meaning, then the vocabularies of the product (`--type-*`, `--cite-*`, `--ctx-*`). Dark mode overrides only the raw layer and only works with the `dark` class on the document root: a nested `.dark` inherits values already resolved for light. The palette is in hex on purpose, to match the approved design exactly; only what is translucent uses `rgba()`. `/dev/design` shows every token and component in both themes, and a change to a screen must leave it identical ([D-011](../../decisions/D-011-color-has-meaning.md)).

## Caching strategy

Query keys are hierarchical (`QUERY_KEYS.sources(notebookId)`), but invalidation is deliberately **broad** (`['sources']` catches everything) — a precision/simplicity trade-off. Frequently changing data uses `refetchOnWindowFocus: true`.

## Auth

The token is validated by an actual API call (`/notebooks`), not JWT decoding, with a 30-second cache in the auth store. The response interceptor clears auth and redirects to `/login` on 401. Logout is client-side only.

## Error handling

`getApiErrorMessage()` (`lib/utils/error-handler.ts`) tries an i18n mapping first, then falls back to the backend's descriptive message — which the backend error-classification system already makes user-friendly (see [architecture.md](architecture.md#how-a-model-call-happens)). Mutations surface errors as toasts; an app-level ErrorBoundary catches render errors.
