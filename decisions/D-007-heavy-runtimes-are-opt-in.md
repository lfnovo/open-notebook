---
id: D-007
title: "Heavy extraction runtimes are opt-in"
status: active
refines: [D-002]
---

# D-007: Heavy extraction runtimes are opt-in

## Context

Some extraction engines are far heavier than the rest of the product: document layout and OCR bring a machine-learning stack, and rendering web pages brings a browser. Most users need neither. One of them once shipped in every image, while another was offered in Settings without being installed ([#1122](https://github.com/lfnovo/open-notebook/issues/1122)).

## Decision

There is one lean image. A heavy runtime is off until the operator turns it on, and then it is installed when the container starts, with the downloads kept on the data volume. If the installation fails, the application starts without it. The product only offers a runtime that is really usable at that moment.

## Alternatives considered

- **Everything in the image.** Several gigabytes for features most people do not use.
- **A second, full image.** Twice the release matrix, and a choice before the first use. To be revisited if the installation at start proves too hard.
- **Keep the installed environment on the volume.** It breaks when the Python of the image changes. The download cache does not.

## Consequences

- The first start with a runtime turned on takes minutes.
- An installation without network keeps the runtimes off ([#374](https://github.com/lfnovo/open-notebook/issues/374)).
