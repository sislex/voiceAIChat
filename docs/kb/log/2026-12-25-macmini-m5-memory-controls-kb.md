---
title: memory-controls-kb
date: 2026-12-25
machine: macmini-m5
author: unknown
---

# memory-controls-kb

## Changes

Documented the server-side user-memory controls, consent publication lifecycle
and effective retention deadlines after the merged implementation.

## Findings

`MemoryRepo.selectMemory` is the turn-selection boundary. It applies the user
read switch, excluded categories, authorization and expiry before returning
content. The settings check in request assembly can avoid the fact repository
entirely while memory use is paused.

## Updated topics

- [User memory](../server-internals.md#user-memory)
- [User memory persistence](../data-auth.md#user-memory-persistence)
- [REST contract](../protocol.md#user-memory-rest-api)
- [Shared contract](../shared.md#user-memory-contract)

## Follow-up

Client controls remain owned by the separate UI task.
