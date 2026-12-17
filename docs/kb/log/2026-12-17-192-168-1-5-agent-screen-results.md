---
title: agent-screen-results
date: 2026-12-17
machine: 192-168-1-5
author: sislex
---

# agent-screen-results

## Agent 0.31 result compatibility

- Updated `docs/kb/server-internals.md#machine-screen-command-dispatch` based on
  `apps/server/src/agents/remoteScreen.ts` and `packages/shared/src/remoteScreen.ts`.
  Browser actions return an empty object, screen input returns `{ done: true }`,
  and AX nodes with IDs can omit their role.
- `apps/server/src/routes/remoteScreen.test.ts` reproduced HTTP 502 on navigation
  before the fix and verified HTTP 200 for all eight browser commands and screen input afterward.
