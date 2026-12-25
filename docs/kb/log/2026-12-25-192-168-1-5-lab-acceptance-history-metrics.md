---
title: lab-acceptance-history-metrics
date: 2026-12-25
machine: 192-168-1-5
author: sislex
---

# lab-acceptance-history-metrics

## Что сделано

- Reconciled the Laboratory acceptance metrics and history behavior with the merged code.
- Refreshed the six mandatory tracked topics after checking their source areas.

## Что выяснили (факты, которых не было в KB)

- Acceptance history bypasses the ordinary 50-row default and 200-row cap by paging accessible experiments 50 at a time, then matching `specHash`.
- Local success requires a passed Gemma lane without resolution to a remote lane; unknown attempt cost remains unknown, and `no_successes` takes precedence.

## Куда занесено

- `docs/kb/server-internals.md`; related contracts remain in `protocol.md` and `shared.md`.

## Открытые вопросы / что осталось

- None.
