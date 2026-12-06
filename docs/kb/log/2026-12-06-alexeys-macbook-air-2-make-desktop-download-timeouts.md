---
title: make-desktop-download-timeouts
date: 2026-12-06
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# make-desktop-download-timeouts

## Changes

- Replaced whole-transfer asset deadlines with per-hop header and pending-read idle timeouts.
- Cancel upstream work on client disconnect; retain Range forwarding.
- Added deterministic tests for slow transfers, idle bodies, header waits and disconnects.

## Verified facts missing from the KB

- The former binary AbortSignal timeout covered the entire body transfer.
- Asset headers now allow 15 seconds per hop; pending body reads allow 60 seconds, excluding downstream backpressure.

## Updated topics

- docs/kb/protocol.md
- docs/kb/server-internals.md

## Validation

- `npm run test:files -- apps/server/src/routes/makeDesktop.test.ts`: 15 tests passed.
- The initial `gate:fast` caught a missing global stream-result type; replaced it with the inferred reader result type.
- Subsequent `npm run gate:fast` runs passed the server typecheck and the Make Desktop tests, but each remote MCP invocation timed out after 300 seconds before the full suite finished. No failing tests appeared in the saved final log.
- Logs: `artifacts/make-desktop-gate-fast.log` and `artifacts/make-desktop-gate-fast-final.log` (local artifacts).

## Remaining verification

- A complete successful `gate:fast` run is still required; the CI command tool was not available in this session.
