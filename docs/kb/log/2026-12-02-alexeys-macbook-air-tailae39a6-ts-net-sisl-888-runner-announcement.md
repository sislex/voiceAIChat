---
title: sisl-888-runner-announcement
date: 2026-12-02
machine: alexeys-macbook-air-tailae39a6-ts-net
author: alexeyrozhnov
---

# sisl-888-runner-announcement

## Changes

Core validates the runner version, installation path and installation marker before probing health. Regression coverage rejects legacy/dev descriptors and preserves official runner routing. The two changed Core test files passed all 23 tests, including preparation from a stale dev descriptor across three Reader deployment mode combinations.

## Verified knowledge

The browser-runner publishes the descriptor; the Agent installs the release and writes its installation marker. Headed mode alone previously allowed dev processes to overwrite the global descriptor.

## Documentation

- docs/kb/architecture.md#user-machine-browser-windows

## Validation limitation

The required `npm run gate:fast` was attempted three times through remote bash with a 300-second timeout. Each MCP call timed out before the complete server suite finished. Typecheck passed; the captured logs contain no failing tests, but the gate is not confirmed successful. The last attempt capped Vitest workers at four without changing test selection. Logs: `artifacts/sisl-888-gate-fast.log` and `artifacts/sisl-888-gate-fast-limited.log`. The CI run-command tool was unavailable in this session. The reported preparation HTTP 413 was not reproduced by these calls.

## Release boundary

The coordinated producer and Agent changes live in their owner repositories on SISL-888: playwrightreader `a32fa1a` and agent `23a0a7b`. Their task gates passed (Reader: four unit tests and one archive startup check; Agent: nine tests). Deploying requires a new owner runner release with descriptor metadata; old port/token-only releases are rejected.
