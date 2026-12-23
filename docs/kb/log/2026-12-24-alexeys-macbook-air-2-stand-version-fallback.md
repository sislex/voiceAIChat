---
title: stand-version-fallback
date: 2026-12-24
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# stand-version-fallback

## Что сделано

- Версия стенда из рабочих копий берётся из блока `application` ответа `/api/health`.

## Что выяснили (факты, которых не было в KB)

- У минимального стенда `version` в health равна null: три модели из четырёх вернули владельцу только коммит.

## Куда занесено

- docs/kb/server-internals.md — раздел о передаче команды стенда
