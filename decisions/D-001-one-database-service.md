---
id: D-001
title: "One database service holds everything a user has to operate"
status: active
---

# D-001: One database service holds everything a user has to operate

## Context

The product needs documents, links between notebooks, sources and notes, full-text and vector search, and a queue of background jobs. The usual stack for that is four services. People run this at home, and every extra service is one more thing to install, back up and upgrade ([#372](https://github.com/lfnovo/open-notebook/issues/372)).

## Decision

SurrealDB is the only database service. Documents, relations, search, embeddings and the job queue live in it, and a feature does not bring another service that the user has to run. A file the application writes by itself on the data volume is not a service.

It is reconsidered only for a reason listed in [#372](https://github.com/lfnovo/open-notebook/issues/372): transaction conflicts with no workaround, performance that tuning cannot fix, a critical security flaw left open, or a mature alternative with the same benefits.

## Alternatives considered

- **PostgreSQL with pgvector.** More mature, but without graph queries, and the queue still needs its own service.
- **SQLite.** The simplest to run, with weak concurrency and no relations of this kind.
- **MongoDB, Redis and Celery, or PostgreSQL with Neo4j.** Familiar, and they give up the single service.

## Consequences

- Backing up the database and the data volume backs up all the content.
- The ecosystem is younger: major upgrades are migration work of their own.
