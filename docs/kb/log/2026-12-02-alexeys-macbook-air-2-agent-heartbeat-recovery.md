---
title: agent-heartbeat-recovery
date: 2026-12-02
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# agent-heartbeat-recovery

## Changes

- Added bounded ping/pong monitoring to registered agent sockets and both remote proxy legs.
- Scoped unregister and inbound application messages to the current socket.
- Added timeout, replacement-race, proxy-leg and published-companion recovery coverage.

## Verified findings

- Core previously sent pings without a pong deadline.
- The proxy's automatic pong could mask a dead companion connection.
- A replaced socket's delayed close could unregister the new connection.
- The pinned companion already reconnects after inbound silence; no owner change is required.

## Validation

- Targeted registry, WebSocket and remote-machines integration tests passed.
- Server typecheck and build passed.
- The gate also selects Knowledge: its typecheck, all 26 tests and build passed.
- The full server suite passed in two unchanged Vitest shards: 251 files,
  2590 tests passed, 53 tests skipped (shard 1: 1327 passed; shard 2: 1263 passed).
- Three foreground `npm run gate:fast` attempts hit the remote tool's 300-second
  limit before the suite completed. The selected typecheck/test/build commands
  were therefore completed separately; no tests were removed. The unified
  invocation has no successful exit result. Full logs remain in
  `artifacts/task-9d829199-*.log`.

## Project-gate KB reconciliation

The supervisor's task gate passed 71 tests with exit code zero; the later scoped
KB check rejected three stale topics. Reviewed each topic's areas against its
checked commit: feature-preview changed only through registry socket identity;
server internals changed through agent WS and proxy monitoring; CI also included
the existing Kanban Compose image pin from `475f8264d`.
Updated those existing topics, touched their review markers and regenerated the
index. No implementation or test changes were needed.

Repair validation: `npm run test:files -- apps/server/src/agents/wsAgent.test.ts apps/server/src/agents/registry.test.ts apps/server/src/machinesBridge/proxy.test.ts`
passed all 60 tests; `npm run -w @voicechat/server typecheck` passed.
`npm run kb:check -- --strict` now lists only the six pre-existing topics already
exempted by the supervisor's scoped check (architecture, conventions, releases,
stt-runner, testing-operations and tts-runner). The supervisor reruns the complete
workflow command.

## Knowledge destination

- docs/kb/machines.md, connection lifecycle.
