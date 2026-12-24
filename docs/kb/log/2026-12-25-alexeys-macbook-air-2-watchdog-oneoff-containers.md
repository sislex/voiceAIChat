---
title: watchdog-oneoff-containers
date: 2026-12-25
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# watchdog-oneoff-containers

## Что сделано

- Сторож прода (`scripts/prod/watchdog.sh`) смотрит только на контейнер сервиса (`oneoff=False`), перепроверяет состояние через 5 секунд, сам читает `/etc/voicechat/production.env` и запускает `docker compose up -d --no-build --no-recreate --no-deps voicechat`.
- Тест `scripts/prod/watchdog.test.mjs` с подставным `docker`.

## Что выяснили (факты, которых не было в KB)

- 24.12.2026 22:23–22:30 UTC прод не отвечал: сторож остановил Core и Kanban.
- У образа Core есть метки compose project и service, поэтому одноразовый `docker run` из него (проверка и продление токенов компонентов) попадал под фильтр сторожа и на мгновение был в `created`.
- systemd отбрасывает строки `export NAME=value` из `EnvironmentFile`, поэтому сторож запускал compose без `COMPOSE_FILE` и `COMPOSE_PROFILES`, пересоздавал сервисы по другому набору файлов и оставлял дубликаты в `created`, которые запускали его снова каждую минуту.
- Восстановление: `docker start` двух контейнеров и удаление ни разу не запускавшихся дубликатов `<id>_voiceaichat-…`.

## Куда занесено

- docs/kb/deploy.md, раздел о стороже.

## Открытые вопросы / что осталось

- Копию на хосте прода деплой не обновляет: после слияния поставить `watchdog.sh` в `/usr/local/bin/voicechat-watchdog`.
