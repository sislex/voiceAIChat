---
title: scenario-model
date: 2026-12-27
machine: macmini-m5
author: unknown
---

# Scenario model preferences

## What changed

- Ordinary turns keep the user's model across both dispatch paths.

## Findings

- Both paths share the dispatcher parser. The dispatcher call has its own model selection.

## Documentation

- docs/kb/server-internals.md (Studio shared-mode change management)

## Open questions

- None.
