---
title: studio-experiments
date: 2026-12-25
machine: macmini-m5
author: unknown
---

# studio-experiments

## Changes

- Added user-scoped Studio policies, separate Lab trials and explicit stage, dependency and suite checks.

## Findings

- Lab already owns the immutable input specs, snapshots for replay are resolved through Chat, and Studio can link experiments through a conditional app_config write in the same transaction.

## Documentation

- docs/kb/server-internals.md, Instruction laboratory

## Follow-up

- Interface work is tracked separately.
