---
title: mode-block-order
date: 2026-12-25
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# mode-block-order

## Что сделано

- Настраиваемый порядок блоков запроса: `blockOrder` общего мода — отдельная версионируемая настройка (`GET/PUT /api/shared-modes/:id/block-order`, `/history`, `/rollback`, только владелец мода, 422 с перечнем нарушений). Группы: rules, knowledge, project, task, board, personalization, instructions, skills, environment, history, currentMessage; `rules` всегда первая. Снимок этапа хранит фактический порядок и `orderRevision`; вариант Лаборатории может нести порядок в черновике набора, сравнение отмечает `orderChanged`.

## Что выяснили (факты, которых не было в KB)

- Без настройки порядка сборка запроса идёт прежним путём и даёт тот же запрос байт в байт. Изменение порядка не меняет ревизии кубиков. Перестановка при повторе этапа требует сохранённых границ групп — старые снимки повторяются только в исходном порядке.

## Куда занесено

- docs/kb/server-internals.md

## Открытые вопросы / что осталось

-
