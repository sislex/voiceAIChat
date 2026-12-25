---
title: studio-usage
date: 2026-12-25
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# studio-usage

## Что сделано

- Счётчики применения кубиков: `GET /api/studio/usage?from&to&projectId&kind&scope` считает по записям этапов и снимков для каждого кубика `attached`, `sent`, `invoked`, `completed`, `failed`, `uniqueTurns`, `lastUsedAt`, `sentBytes`. Рабочие ходы и Лаборатория раздельно (`scope: work | lab`). Этап сборки теперь сохраняет `attachedItemIds`. Отдельной таблицы событий нет.

## Что выяснили (факты, которых не было в KB)

- Снимок хранит только то, что ушло модели; подключённое в конфигурации хода нужно сохранять отдельно. Для ходов до этой правки `attached` неполон — ответ отдаёт `attachedCoverage`, а `coverage` падает, когда срок снимка истёк.

## Куда занесено

- docs/kb/server-internals.md

## Открытые вопросы / что осталось

-
