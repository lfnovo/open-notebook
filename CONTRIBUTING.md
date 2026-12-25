# Contributing to Open Notebook

How work enters the repository and what a PR needs to leave it. Coding rules, for people and agents alike: [AGENTS.md](AGENTS.md). Map of the code: [ARCHITECTURE.md](ARCHITECTURE.md). When documents disagree, an active [decision](decisions/README.md) wins, then ARCHITECTURE.md. What the product is and is not: [VISION.md](VISION.md).

Security problems go through [SECURITY.md](SECURITY.md), never a public issue. Everyone here follows the [Code of Conduct](CODE_OF_CONDUCT.md).

## Before you start
<!-- shared: kept current by the oss-maintainer `setup` skill; delete both markers to make this text yours -->

| You have | Do |
|---|---|
| A small bug fix or a docs fix | Open a PR directly |
| A feature or a change to a public interface | Propose it in a discussion. Once someone will implement it, it becomes an issue; wait for its `ready` label |
| A question | Open a discussion |

Search open issues **and open PRs** for the same work first. To take an issue, ask for it in a comment and wait to be assigned.

An issue is **ready** when it has:

- a problem anyone can reproduce, or a use case with example code;
- a settled design. If a question appears later, ask in the issue;
- acceptance criteria that can be checked one by one;
- the search that finds every affected place, not only a list of files;
- links to the external API's docs, when it depends on one.
<!-- /shared -->

Completing or fixing a translation also goes straight to a PR. Something larger already written, without an issue? Open it as a draft and link a discussion or an issue: we help from there. A large PR without an approved issue may be closed, even when the code is good.

**Decided somewhere else:** AI providers and gateways in [Esperanto](https://github.com/lfnovo/esperanto), extraction engines in [Content Core](https://github.com/lfnovo/content-core/discussions/116). Any host that speaks the OpenAI API already works through [OpenAI Compatible](docs/5-CONFIGURATION/openai-compatible.md). If you represent a product, bring a case that the current options fail on, not a list of features. Tests and CI here do not depend on an external service.

## AI-assisted and agent-generated PRs

Welcome, ours included. Whoever opens the PR is its author: you read and can explain every line, the tests ran and you paste their real output, and the change stays inside its issue. Saying that AI helped is optional.

## Setup

[Development setup](docs/7-DEVELOPMENT/development-setup.md) runs everything from source. [Playbooks](docs/7-DEVELOPMENT/change-playbooks.md) give the steps of each common change, and [Tests](docs/7-DEVELOPMENT/testing.md) the patterns to copy. Branch from `main`.

## Before you open the PR
<!-- shared: kept current by the oss-maintainer `setup` skill; delete both markers to make this text yours -->

- [ ] One subject per PR, with a [conventional](https://www.conventionalcommits.org/) title (`fix:`, `feat:`, `docs:`)
- [ ] Every acceptance criterion of the issue is done, or the PR says which is not and why
- [ ] The checks and "done" lists in AGENTS.md pass, and the diff holds up against `REVIEW.md`
- [ ] `CHANGELOG.md` has an entry under `Unreleased` if a user can notice the change
- [ ] The description lists the decisions the PR follows, contradicts or adds, or says "none"

**Changelog entry.** One or two sentences on what changes for the user and what they must do, with the issue number, in the existing section for its type. Mark it **Breaking** only when working code has to change.

**CI on a first PR** waits for a maintainer to approve it. If it does not start, comment on the PR.

**Review.** Answer each finding with the commit that fixes it or the reason it does not apply. Bots can be wrong; check before you change code.
<!-- /shared -->

A PR is merged as one commit with its title, so write the title for the user: `fix(podcasts): skip unconfigured speaker profiles`. Show screenshots of what changed on the screen. If you edited docs, run `python3 scripts/check_md_links.py`. Conflicts in `CHANGELOG.md` are common: keep both entries.

## Help

[Discord](https://discord.gg/37XJPXfz2w) for a quick question, [Discussions](https://github.com/lfnovo/open-notebook/discussions) for ideas, issues for bugs with steps to reproduce. Look for `good first issue` and `help wanted`.

## Maintainers

Release, labels and triage: [`.maintainer/`](.maintainer/README.md).
