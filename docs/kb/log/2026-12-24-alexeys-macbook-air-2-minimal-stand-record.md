---
title: minimal-stand-record
date: 2026-12-24
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# minimal-stand-record

## Что сделано

- Запуск `public:dev` оставляет запись о стенде в `~/.sislexa/run/minimal-stand.json`; инструмент `machine_stands` показывает его под именем `minimal`.

## Что выяснили (факты, которых не было в KB)

- Локальная модель в лаборатории на вопрос о версии стенда ПК сделала 10 вызовов bash и не ответила: стенд в `F:\ChatAI` инструмент стендов не видел.

## Куда занесено

- docs/kb/server-internals.md — раздел о передаче команды стенда
