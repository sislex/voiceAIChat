---
title: chat-storage-id-paths
date: 2026-12-16
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# chat-storage-id-paths

## Что сделано

- Unified machine and Storage chat paths and the default Sislexa storage root.
- Added restartable in-space migration and regression tests.

## Что выяснили (факты, которых не было в KB)

- The previous journal could contain both title folders and chat-<id> folders.
- Physical and virtual aliases must both survive migration.

## Куда занесено

- docs/kb/server-internals.md
- docs/kb/machines.md

## Открытые вопросы / что осталось

- None.
