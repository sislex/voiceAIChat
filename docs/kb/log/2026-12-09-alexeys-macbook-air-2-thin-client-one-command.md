---
title: thin-client-one-command
date: 2026-12-09
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# thin-client-one-command

## Что сделано

- В Core добавлены команды `npm run thin` (Docker), `npm run thin:dev` (без Docker) и `npm run thin:stop`: после клона voiceAIChat тонкий клиент запускается одной командой.
- Скрипт спрашивает адрес Core и токен, если их нет в `.env` проекта, сам клонирует Core UI в рабочую папку и запускает клиент.
- Для Core с частным сертификатом скрипт сам находит корневой сертификат в рабочей папке или спрашивает путь к нему и запоминает в `SISLEXA_CORE_CA`.

## Что выяснили (факты, которых не было в KB)

- Для запуска в Docker зависимости Core и Core UI ставить не нужно: хватает git, Node, Docker и sh.

## Куда занесено

- docs/kb/deploy.md — абзац «Thin client from this repository».

## Открытые вопросы / что осталось

- На Windows режим Docker требует sh из Git Bash; из cmd/PowerShell без него работает только `thin:dev`.
