---
title: roles-stage-wait
date: 2026-12-29
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# roles-stage-wait

## Что сделано

- Этап режима «С ролями» ждёт результата до четырёх минут в одном вызове; `stand_check` и `page_check` модель вызывает вместе.

## Что выяснили (факты, которых не было в KB)

- Предел 45 с почти всегда приводил к повторному вызову `research` и `page_check`: это лишний шаг основной модели со всем контекстом. Нужен раннер 0.3.38.

## Куда занесено

- docs/kb/server-internals.md
