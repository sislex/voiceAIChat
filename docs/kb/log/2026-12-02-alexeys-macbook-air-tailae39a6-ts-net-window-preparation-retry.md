---
title: window-preparation-retry
date: 2026-12-02
machine: alexeys-macbook-air-tailae39a6-ts-net
author: alexeyrozhnov
---

# window-preparation-retry

## Changes

- Allow a window preparation request to retry an error after a 30-second cooldown measured from failure.
- Preserve concurrent request deduplication and ignore completed results from replaced attempts.
- Add regression tests for error responses, disconnected machines, status events and late results.

## Verified facts

- Error entries previously blocked subsequent ensure requests indefinitely; status reads do not initiate preparation.

## Documentation

- docs/kb/server-internals.md#headed-browser-window-orchestration

## Open questions

- None.
