---
title: studio-change-management
date: 2026-12-26
machine: macmini-m5
author: unknown
---

# Studio change management

## Work completed

- Added shared release contracts and authenticated Studio release routes.
- Added staged assignment, threshold evaluation, immediate isolation stop,
  rollback/close behavior and Lab-gated resumption.
- Integrated release pinning and metrics with the cart stage while preserving
  first-task behavior during merge conflict resolution.
- Added focused server tests and request-based acceptance instructions.

## New verified facts

- Release state is stored with compare-and-swap updates in app configuration.
- Historical shared-mode revisions retain current grants and must remain
  compatible with the current mode before execution.
- A job UUID is reserved before its external operation, preventing replay.

## Knowledge destination

- docs/kb/fragments/server-internals.md/2026-12-26-c561a7b7-befd-400d-83c8-adfba37dc659.md

## Remaining work

- The separate Studio interface can render the server state in a later task.
