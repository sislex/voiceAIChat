---
title: builtin-revisions-snapshot-retention
date: 2026-12-25
machine: 192-168-1-5
author: sislex
---

# builtin-revisions-snapshot-retention

## Changes

Fast-forwarded the task's Core owner branch to the upstream PR repair
170374db, removing builtin_revisions from the snapshot-sensitive table list.
Added a regression assertion that the table remains chat-owned, exists in the
schema, and is retained in environment snapshots.

## Verified evidence

Before the repair, ownership.test.ts:31 failed because the sensitive-table
classification included builtin_revisions while snapshot-exclude.txt did not.
The built-in prompt and route tests passed. After the repair, all 17 tests passed:

`npm run test:files -- apps/server/src/db/ownership.test.ts apps/server/src/prompt/builtinItems.test.ts apps/server/src/routes/studioBuiltinItems.test.ts`

## Knowledge updated

- docs/kb/llm.md: built-in revision history retention in environment snapshots.

## Remaining verification

The supervisor reruns the full owner gate and typecheck. No production data,
credentials, snapshot export or restore operations were performed.
