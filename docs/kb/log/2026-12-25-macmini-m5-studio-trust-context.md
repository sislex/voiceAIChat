---
title: studio-trust-context
date: 2026-12-25
machine: macmini-m5
author: unknown
---

# studio-trust-context

## Changes

- Split trust reports by task, model and Core version with per-context privacy checks.
- Added read-only dependency checks and suspension after consecutive errors.
- Covered Make preview isolation, recovery, stale dependencies and suppressed groups.

## Evidence

- Packed snapshots store a content hash for tool schemas. Trust can use it without loading request blobs.
- Reading a trust report does not enqueue a freshness check.

## Topics

- docs/kb/server-internals.md
- docs/kb/protocol.md
