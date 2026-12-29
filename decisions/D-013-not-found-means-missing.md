---
id: D-013
title: "Only a missing record is reported as not found"
status: active
---

# D-013: Only a missing record is reported as not found

## Context

Every failure to read a record was reported as "not found", a dropped connection or a transaction conflict included. A client got a 404 for a database that was down, and a background job gave up on a record that was still there ([#1363](https://github.com/lfnovo/open-notebook/issues/1363)).

## Decision

"Not found" is said only when the record does not exist, and it is permanent: a request for it gets a 404 and a job does not try again. Any other failure to read is a failure of the database: the client gets a 500 and a job may try again.

## Alternatives considered

- **Let each caller tell them apart.** The information is already lost by then, or has to be guessed from the text of the message.
- **Return nothing for a missing record.** Every caller has to remember to check.

## Consequences

- A record deleted while its job waits ends the job without retries.
- An outage is visible as an outage.
