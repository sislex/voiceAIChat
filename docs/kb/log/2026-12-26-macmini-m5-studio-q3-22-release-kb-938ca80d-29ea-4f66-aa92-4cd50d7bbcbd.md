---
title: studio-q3-22-release-kb
date: 2026-12-26
machine: macmini-m5
author: unknown
---

# studio-q3-22-release-kb

## Что сделано

- Documented the shared-mode release HTTP API, shared contracts, server state machine, and cart integration.
- Reconciled the mandatory protocol and shared topics with the merge snapshot.

## Что выяснили (факты, которых не было в KB)

- Release state uses compare-and-swap app configuration updates and pins compatible mode revisions while applying current grants.
- Isolation stops assignment without waiting for a minimum sample; resumption requires a newer revision and a post-stop clean Lab run.
- Cart operations reserve their UUID before the provider call, preventing side-effect replay.

## Куда занесено

- docs/kb/protocol.md
- docs/kb/shared.md
- docs/kb/server-internals.md

## Открытые вопросы / что осталось

- The separate Studio interface remains outside this server task.
