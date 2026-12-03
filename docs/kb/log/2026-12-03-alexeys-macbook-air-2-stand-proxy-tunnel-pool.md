---
title: stand-proxy-tunnel-pool
date: 2026-12-03
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# stand-proxy-tunnel-pool

## Changes

Added a lease-scoped HTTP tunnel pool (24 connections, 30-second idle timeout) and a 30-second exact-cookie authorization cache. WebSocket upgrades and external URL validation retain fresh checks.

## Verified facts

A 500-request regression uses at most 24 tunnels and reuses them afterward. Existing agent-frame tests now check CoreTunnel reuse alongside SSE and WebSocket forwarding. Missing sessions, foreign users and expired authorization are rejected.

## Knowledge topic

- docs/kb/server-internals.md#dev-stand-access-proxy

## Validation

- `npm run gate:task -- --base HEAD`: exit 0, server typecheck and 47 tests across four files, 45.122 seconds.
- `npm run gate:fast`: attempted three times; the remote MCP call timed out after 300 seconds each time. The final run passed server typecheck (4 seconds), then timed out during the server test suite without a reported test failure. Full validation remains incomplete. The last two attempts used `VITEST_MAX_FORKS=4 VITEST_MIN_FORKS=1` without changing test selection.
- Logs: `artifacts/gate-task-stand-proxy.log`, `artifacts/gate-fast-stand-proxy.log` (local, ignored artifacts).
- `git diff --check`: passed.

## Remaining validation

The required fast gate must finish on an executor with sufficient time/resources. The production Make preview needs verification after deployment; this task does not deploy.
