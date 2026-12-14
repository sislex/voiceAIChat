---
title: deploy-compose-secret-isolation-kb
date: 2026-12-06
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# deploy-compose-secret-isolation-kb

## Что сделано

- Сверены с merge SHA пути production deploy, release-manager и регрессионные проверки; обновлена свежесть затронутых тем.

## Что выяснили (факты, которых не было в KB)

- Deploy-пути удаляют унаследованные VC credential-переменные перед Compose, оставляя checkout env-файл источником runtime-секретов.
- Release-manager использует deployment-режим адаптера, сохраняя метаданные релиза, выбор приложений, цепочку COMPOSE_FILE и Docker-настройки.
- Регрессия проверяет окружение обоих путей и чтение повторно ротированных credentials из env-файла.

## Куда занесено

- docs/kb/deploy.md
- docs/kb/features/releases.md
- docs/kb/testing-operations.md

## Открытые вопросы / что осталось

- Нет.
