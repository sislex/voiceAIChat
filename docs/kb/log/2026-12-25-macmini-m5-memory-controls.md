---
title: memory-controls
date: 2026-12-25
machine: macmini-m5
author: unknown
---

# memory-controls

## Changes

Added independent memory switches, category exclusions, project publication
consents and retention limits in Core.

## Findings

The settings port can skip all fact access on paused turns. The injected
database clock governs access independently of physical cleanup.

## Updated topics

- [User memory](../server-internals.md#user-memory)
- [Memory persistence](../data-auth.md#user-memory-persistence)
- [Environment snapshots](../deploy.md)

## Follow-up

Client controls belong to the UI task.
