---
title: operator-train-resume-kb
date: 2026-12-21
machine: 192-168-1-5
author: sislex
---

# operator-train-resume-kb

## Что сделано

- Сверены и актуализированы темы безопасного возобновления release train, операторского MCP и его тестирования.
- Зафиксирован контракт частичной стоимости беседы.

## Что выяснили (факты, которых не было в KB)

- Launcher job ID отличается от UUID журнала runner; связь извлекается только из остановленного задания и повтор создаёт новый job ID.
- `Conversation.costUsd` при `partial` содержит известный подытог, а при `unknown` равен `null`; старый partial-кэш без суммы пересчитывается.

## Куда занесено

- `docs/kb/features/kb-usage.md`
- `docs/kb/deploy.md`
- `docs/kb/server-internals.md`
- `docs/kb/testing-operations.md`

## Открытые вопросы / что осталось

- Нет.
