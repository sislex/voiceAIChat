---
title: agent-stream-heartbeat-grace
date: 2026-12-02
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# agent-stream-heartbeat-grace

## Changes

Core and both proxy legs refresh pending heartbeat deadlines on inbound messages.
The pong timeout defaults to 45 seconds (VC_AGENT_PONG_TIMEOUT_MS).
Transport disconnect retains running exec IDs for a 30-second reconnect grace
(VC_AGENT_EXEC_RECONNECT_GRACE_MS), without resending commands.

## Verified behavior

The previous monitor ignored application traffic and expired after 10 seconds.
Registry transport cleanup previously rejected running commands immediately.
The new grace retains output callbacks and buffered results; explicit removal,
cancellation and command guard deadlines still clean up pending entries.
Core does not replay messages lost by the companion.

## Updated topics

- docs/kb/machines.md
- docs/kb/server-internals.md
- docs/kb/features/ci-runner.md
- docs/kb/features/feature-preview.md

## Validation

- Focused test:files run: 72 tests passed in registry, wsAgent and machinesBridge/proxy.
- Server typecheck passed inside gate:fast (last run: 6.28 seconds, exit 0).
- Required gate:fast remains unverified: remote execution repeatedly exceeded its
  300-second limit or lost the agent connection during server tests. Attempts
  included default parallelism and explicit two/four Vitest workers. No complete
  passing gate result was obtained.
- Full captured output is in artifacts/SISL-891-gate-fast*.log (local artifacts).
