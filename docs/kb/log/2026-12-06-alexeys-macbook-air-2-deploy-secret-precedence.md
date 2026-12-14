---
title: deploy-secret-precedence
date: 2026-12-06
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# deploy-secret-precedence

## Что сделано

- `compose_env.py` при деплое убирает из окружения Compose только те унаследованные секреты, которые заданы в `.env` чекаута; `secret-keys` принимает `--file`.

## Что выяснили (факты, которых не было в KB)

- Выпуск 0.1.633 упал на сборке: `VC_APPLICATION_STORAGE_TOKEN` есть только в `/etc/voicechat/production.env`, а прежняя изоляция вырезала все унаследованные секреты.
- В `production.env` лежит устаревший `VC_GITHUB_TOKEN`, актуальный — в `.env` чекаута.

## Куда занесено

- docs/kb/deploy.md (раздел «Переменные окружения»)

## Открытые вопросы / что осталось

- Обновить `VC_GITHUB_TOKEN` в `/etc/voicechat/production.env` (делает владелец).
