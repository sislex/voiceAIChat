---
title: studio-plan
date: 2026-12-25
machine: macmini-m5
author: unknown
---

# studio-plan

## Changes

Added the shared Studio plan contract, REST routes and integration tests for SISL-1033.

## Findings

SettingsRepo already stores Studio publications and mode history in app_config.
The plan uses separate immutable revision keys and retains retired task numbers.

## Documentation

- docs/kb/server-internals.md#studio-plan-and-remarks

## Follow-up

Import the initial numbered document separately from Core UI.
