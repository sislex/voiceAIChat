---
title: studio-mode-preview
date: 2026-12-25
machine: macmini-m5
author: unknown
---

# studio-mode-preview

## Changes

- Added read-only mode draft preview and shared request ordering with the inspector and Studio cards.

## Findings

- The turn reordered compiled blocks after the inspector stopped processing them.
- Merged hints keep their source IDs and a single revision across preview and dispatch.

## Documentation

- docs/kb/server-internals.md, Instruction laboratory, Mode editor (4.2).
