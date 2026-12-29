---
id: D-004
title: "Long work runs in the background, with a visible state"
status: active
pairs_with: [D-001]
---

# D-004: Long work runs in the background, with a visible state

## Context

Ingesting content, embedding it, generating insights and producing podcasts take from seconds to many minutes, and the same job can be fast on a workstation and slow on a home server. None of that may block the use of the product.

## Decision

Long work is a job on a separate worker. Submitting it returns at once, its state can be read at any time, and it outlives the request and the restart of the API. A failure is explicit, and one that trying again cannot fix is not tried again. The interface never waits for a job to finish.

A caller of the API may ask to wait for the result, and then the same job runs. The queue behind this is an implementation detail and can be replaced ([#381](https://github.com/lfnovo/open-notebook/issues/381)).

## Alternatives considered

- **Do it inside the request.** It ties the job to a connection that a proxy or a browser will drop.
- **Tasks inside the API process.** They die with it, without a state or a retry.
- **Celery and Redis.** Proven, and two more services for the user to run ([D-001](D-001-one-database-service.md)).

## Consequences

- Without the worker, jobs wait in the queue and nothing happens.
- A job has to survive being retried.
