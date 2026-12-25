---
title: stage-comparison
date: 2026-12-25
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# stage-comparison

## Что сделано

- Сравнение повторов этапа с оригиналом: `GET /api/conversations/:id/turns/:turnId/stages/:stageId/comparison` → `{ original, replays, ranking }`. У строки вид отличия от оригинала (`model`, `capabilities`, `both`, `none`); пары `both` видны, но помечены `comparable: false` и в рейтинг не входят. Регрессия — оригинал прошёл, повтор нет. Стоимость суммируется по всем попыткам. Правило ранжирования общее с `summarizeLabRuns`; `analyzeLabRuns` получил те же поля отличия.

## Что выяснили (факты, которых не было в KB)

- У строки оригинала стоимость и ответ пока `null`: стоимость этапа в `turn_stages` не хранится, ответ лежит в снимке.

## Куда занесено

- docs/kb/server-internals.md

## Открытые вопросы / что осталось

-
