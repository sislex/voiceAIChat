---
title: studio-memory-lifecycle
date: 2026-12-25
machine: macmini-m5
author: unknown
---

# Studio memory lifecycle

## Implementation

- Added owner-only archive, revocation, deletion and checked restoration of versioned facts.
- Recorded turn references for snapshot cleanup and replayed durable deletions before database readiness.

## Findings

- Memory selection uses SQL without a separate search cache. Replay skips memory injection, but stored stage outputs can contain the fact.
- An archived child can pass a new check against a corrected parent. A change during the check prevents publication.

## Documentation

- [Server internals](../server-internals.md#user-memory)
- [Shared](../shared.md#user-memory-contract)

## Verification

- SQLite backup restoration, access changes, failed and successful tests, and rejection of deleted versions are covered by `studio/memory.test.ts`.
