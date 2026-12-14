---
title: release-train-no-tests
date: 2026-12-06
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# release-train-no-tests

## Что сделано

- `release-train run --from-dev --no-tests`: выпуск из dev без гейтов модулей и Core.
- `--apps core`: выпуск одного Core без обхода через приложение без изменений.
- В Release Center у проекта Sislexa `fastReleaseTestCommand` заменён на заглушку — подготовка ветки около минуты.

## Что выяснили (факты, которых не было в KB)

- Быстрый гейт подготовки занимал 8–10 мин: unit-тесты ~3,9 мин (сервер 3,5), браузерные ~3 мин (routeResources 2,2), остальное ~1 мин; деплой ~3 мин.
- `--apps core` раньше отвергался (`Unknown app: core`), выпуск одного Core шёл через `--apps analytics`.

## Куда занесено

- docs/kb/deploy.md

## Открытые вопросы / что осталось

- Проверить первый выпуск в новом режиме по времени от dev до прода.
