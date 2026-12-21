---
title: operator-stand-sync-dev
date: 2026-12-21
machine: 192-168-1-5
author: sislex
---

# operator-stand-sync-dev

## Что сделано

- Added stand_sync_dev to synchronize Make checkouts after merging into dev.

## Findings

- Bound stands use the status operation. Core can restart project previews and reapply live to existing conversation worktrees under its Make mutation lock.

## Documentation

- docs/kb/server-internals.md
