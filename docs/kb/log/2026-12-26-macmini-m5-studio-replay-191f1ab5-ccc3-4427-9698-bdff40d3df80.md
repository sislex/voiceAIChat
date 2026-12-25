---
title: studio-replay
date: 2026-12-26
machine: macmini-m5
author: unknown
---

# studio-replay

## Changes

Seeded a full turn snapshot for Studio replay, corrected attempt accounting,
pinned Lab models and added result-based tool checks.

## Findings

A quarantine incident requires a full source snapshot even for mode-free
replays. The isolated action selection and dependent tool run have distinct
success conditions.

## Documentation

- docs/kb/fragments/server-internals.md/2026-12-26-c992da44-dcd2-4f1f-ad1b-1d25d1b6b4e1.md
- docs/studio-demo.md

## Verification scope

The integration test drives the server with a simulated model and the real
virtual-file MCP handler. Live Model API acceptance requires a token.
