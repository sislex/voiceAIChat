---
title: deploy-compose-env-path
date: 2026-12-06
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# deploy-compose-env-path

## Что сделано

- `deploy.sh` берёт `compose_env.py` из чекаута (`$REPO/scripts/prod`), а не рядом с собой.

## Что выяснили (факты, которых не было в KB)

- На проде `voicechat-deploy` — копия deploy.sh в `/usr/local/bin`; рядом лежит `compose_env.py` от 19.10 без `secret-keys`, из-за этого деплой 0.1.634 упал до пересоздания контейнеров (exit 2).

## Куда занесено

- docs/kb/deploy.md (раздел «Переменные окружения»)

## Открытые вопросы / что осталось

- Устаревший `/usr/local/bin/compose_env.py` на проде больше не используется; можно удалить.
