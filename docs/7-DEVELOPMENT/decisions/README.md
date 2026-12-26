# Decision Records

The project's decision log: short, dated, immutable records of structural decisions. They answer *"why is it like this?"* months later, and prevent settled discussions from being reopened without knowing they were settled.

Two kinds, same format:

- **ADR** (Architecture Decision Record) — technical choices: `ADR-NNN-slug.md`
- **PDR** (Product Decision Record) — product direction and scope: `PDR-NNN-slug.md`

The **current rules** distilled from these records live in [VISION.md](../../../VISION.md) (product identity + posture) and [design-principles.md](../design-principles.md) (engineering practices). Records are the memory; those pages are the law.

## Rules

1. **Records are immutable.** Reversing a decision means writing a *new* record and marking the old one `Superseded by ADR-NNN` in its Status line — never editing history.
2. **Write it in the same PR.** A design that resolves an open structural question ships with its record. Half a page, written while the context is loaded — not a documentation session later.
3. **Keep it to half a page.** Four sections: Context, Decision, Alternatives considered, Consequences. If it needs more, link an issue or doc for the depth.
4. **Number sequentially** within each prefix (ADR-005 comes after ADR-004, independent of PDRs). The maintainer assigns the number at merge: in a PR, name the file `ADR-0XX-<slug>.md`, and the next free number and the index row below are added when it lands. This avoids several open PRs claiming the same number. ADR-010 is currently unassigned: it was once set aside for the unmerged PR #1332, so the index jumps from 009 to 011.

## Template

```markdown
# ADR-NNN: <Title>

- **Status**: Accepted | Superseded by ADR-NNN
- **Date**: YYYY-MM
- **Related**: #issue, other records

## Context
What was the situation and the forces at play? (2-5 sentences)

## Decision
What we decided, stated as a rule someone can follow.

## Alternatives considered
What else was on the table and why it lost. (bullets)

## Consequences
What this makes easier, what it makes harder, what to watch. (bullets)
```

## Index

| Record | Title | Status |
|---|---|---|
| [ADR-001](ADR-001-surrealdb.md) | SurrealDB as the database | Accepted |
| [ADR-002](ADR-002-external-libraries.md) | Delegate platform/media support to focused external libraries | Accepted |
| [ADR-003](ADR-003-streamlit-to-nextjs.md) | Migrate the UI from Streamlit to Next.js | Accepted |
| [ADR-004](ADR-004-background-workers.md) | Long-running work runs on background workers | Accepted |
| [ADR-005](ADR-005-release-confidence-process.md) | Releases pass a risk-based confidence process, gated on the real image | Accepted |
| [ADR-006](ADR-006-migration-granularity.md) | Migration granularity follows merge granularity, not release granularity | Accepted |
| [ADR-007](ADR-007-optin-runtimes.md) | Heavy extraction runtimes (Docling, Crawl4AI local) are opt-in, installed at startup | Accepted |
| [ADR-008](ADR-008-notebook-scoped-search.md) | Notebook scope is an optional filter on the existing search functions | Accepted |
| [ADR-009](ADR-009-pbkdf2-credential-encryption.md) | PBKDF2 credential key derivation with versioned ciphertext | Accepted |
| [ADR-011](ADR-011-design-token-system.md) | Visual identity is a token contract in globals.css, reviewed through /dev/design | Accepted |
| [ADR-012](ADR-012-provider-endpoint-overrides.md) | Provider endpoint overrides are declared in the registry | Accepted |
| [ADR-013](ADR-013-objectmodel-get-error-contract.md) | ObjectModel.get raises NotFoundError only for a missing record | Accepted |
| [ADR-014](ADR-014-same-host-cors-without-password.md) | Same-host CORS default when no password is set | Accepted |
| [ADR-015](ADR-015-graph-streamed-chat-turns.md) | Chat turns stream from inside the graph, over an async bridge to the SQLite checkpointer | Accepted |
| [ADR-016](ADR-016-citation-rendering-remark-plugin.md) | Citations render through one remark plugin, not per-surface string pre-processing | Accepted |
| [ADR-017](ADR-017-document-language-direction.md) | The UI language and direction are applied to the root document | Accepted |
| [ADR-018](ADR-018-rtl-layout-mirroring.md) | Layouts mirror through logical utilities and the direction context | Accepted |
| [PDR-001](PDR-001-single-user-first.md) | Single-user first; don't preclude multi-user | Accepted |
| [PDR-002](PDR-002-provider-agnostic-core.md) | Provider-agnostic core by default | Accepted |
