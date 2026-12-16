---
title: kanban-machines-proxy
date: 2026-12-17
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# kanban-machines-proxy

## Что сделано

- Core проксирует `/api/kanban/machines` в Kanban: перенос каталогов агентом (SK-189/SK-191) стал доступен через Core.

## Что выяснили (факты, которых не было в KB)

- Маршрут Kanban `/api/agents/:id/storage/migrate` перекрывался одноимённым маршрутом Core (перенос только `ChatAI`, без dry-run); после SK-191 Kanban использует `/api/kanban/machines/...`, но Core этот префикс не проксировал — ответ 404.

## Куда занесено

- docs/kb/server-internals.md — Operator handoff integration
