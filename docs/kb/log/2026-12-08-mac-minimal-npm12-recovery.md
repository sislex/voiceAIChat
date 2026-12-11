---
title: minimal-npm12-recovery
date: 2026-12-08
machine: mac
author: voicechat-ci
---

# minimal-npm12-recovery

## Verified changes

Reviewed the minimal installer, recovery dispatch, root npm configuration and
regression tests from 6fa8662a4. Reconciled the four topics flagged by the scoped
workflow check. Architecture review also covered intervening remote speech memory
handling and tool-transit reconnect/retry changes; conventions review covered the
Core UI pin and Shared overrides in package.json.

## Updated topics

- docs/kb/architecture.md
- docs/kb/conventions.md
- docs/kb/deploy.md
- docs/kb/testing-operations.md

## Validation

`npm run test:files -- scripts/minimal.test.mjs scripts/public-build.test.mjs`
passed all 22 tests. `npm run kb:check -- --strict` reports only the 19 pre-existing
topics already exempted by the supervisor's scoped check; none of the four repaired
topics remains stale. No implementation or type definitions changed.
