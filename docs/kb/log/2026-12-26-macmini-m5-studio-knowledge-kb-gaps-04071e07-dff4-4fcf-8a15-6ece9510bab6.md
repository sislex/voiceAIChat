---
title: studio-knowledge-kb-gaps
date: 2026-12-26
machine: macmini-m5
author: unknown
---

# studio-knowledge-kb-gaps

## Что сделано

- Closed the three reported Studio knowledge gaps after checking the route, policy helpers, persistence, schemas and regression tests.

## Что выяснили (факты, которых не было в KB)

- `studioKnowledge.ts` owns HTTP validation, viewer authorization, writes, search, history, transfer and structured constraint responses.
- `studio/knowledge.ts` derives publishing rights and presentation metadata, then selects applicable enabled defaults from rows already scoped by the repository.
- Remote Identity owners no longer require a matching local `users` row; personal project context is authorization-only and is stored as null.

## Куда занесено

- docs/kb/server-internals.md
- docs/kb/protocol.md
- docs/kb/data-auth.md

## Открытые вопросы / что осталось

- None.
