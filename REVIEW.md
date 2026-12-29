# Reviewing a pull request

What blocks a merge, for people and bots alike. Judge by the active [decisions](decisions/INDEX.md), then [ARCHITECTURE.md](ARCHITECTURE.md), then [AGENTS.md](AGENTS.md), and name the rule in the finding. A preference with no rule behind it does not block.

## Severity
<!-- shared: kept current by the oss-maintainer `setup` skill; delete both markers to make this text yours -->

| Level | Use it for |
|---|---|
| **P1, blocks** | A bug you can demonstrate with an input and its wrong result; a broken public contract; an active decision contradicted; a leaked secret; an acceptance criterion missing without a reason |
| **P2, fix or answer** | A missing test for changed behaviour; a sibling path left out; docs that contradict the code |
| **P3, optional** | Wording, style, naming. One comment for all of them |

## Every finding

- **One comment per root cause**, listing every place it appears. If a second fix lands on the same spot, question the design instead of asking for a third patch.
- **Proof.** Give the input, the result and the expected result. A claim about an external API links to its official docs; without a link, ask a question.
- **After a fix, read the whole diff again.** "Addressed" is a claim: check it in the code.
- An old bug the PR reveals: ask for it here if it is small and of the same kind, otherwise open an issue.
- When a finding repeats across PRs, say which document or check would have prevented it.
<!-- /shared -->

## What gets missed here

- **The twin.** The most common finding: a fix in the notebook chat, one branch of adding a source, or one method of a path, and not in the other. The issue's list is often incomplete.
- **Late and repeated answers.** A response, an error or a creation that arrives after the user moved on; a second click that starts a second job; a state saved over a newer one.
- **Wired only halfway.** The hook supports it and no page passes it; the CHANGELOG promises a button that does not appear; a migration is not registered, or a provider is missing from one of its [lists](docs/7-DEVELOPMENT/change-playbooks.md).
- **Around the common path.** In a graph, a model called without `provision_langchain_model()`, `classify_error()` or `clean_thinking_content()`; a source saved and never embedded.
- **Order of writes.** Something saved, queued or embedded before the check that refuses the request.
- **Tests narrower than their title,** or a fix in a review round with no test of its own.
- **Text on the screen.** A number next to a fixed word, a product name translated, two buttons of one dialog that read the same, a layout that nobody saw on a narrow screen.
- **Docs copied from the twin,** describing what the other one does; steps that nobody followed from the start.

## Security, always P1

- A key or a secret in an answer, a log, an error message or a command line; an internal path, a query, a stack trace or configuration in an answer.
- A value of the user placed unchecked in the text of a query, a template or a path, and an address of the user called without `validate_url()`. Private addresses are allowed on purpose. How to do each one: [security.md](docs/7-DEVELOPMENT/security.md).
- A change to passwords, credentials, encryption, migrations or deletion without a test.

## Decisions that matter most

- [D-020](decisions/D-020-provider-agnostic-core.md): what works with one provider only needs its own decision.
- [D-019](decisions/D-019-single-user-first.md): nothing new rules out several users.
- [D-006](decisions/D-006-migrations-are-final-on-main.md): a migration on main is not edited.
- [D-004](decisions/D-004-long-work-in-background.md): long work is a job that can run twice.
- [D-013](decisions/D-013-not-found-means-missing.md): only a missing record is "not found".
- [D-011](decisions/D-011-color-has-meaning.md), [D-018](decisions/D-018-layout-mirrors.md): colors by meaning, sides by reading direction.

A new structural choice, or one that a user would feel, comes with its own [decision](decisions/README.md) in the same PR; without one it is a P2.

A feature that [VISION.md](VISION.md) lists under "is not" is out, however good the code.

## Changelog

A missing entry for a change users can notice is a P2. Ask for **Breaking** only when working code has to change; a fix that restores the documented behavior is not breaking.
