---
title: make-git-integration
date: 2026-12-06
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# make-git-integration

## Что сделано

- Агент 0.28.0 (git.run) закреплён в Core, контракты 1.7.0.
- Core принимает ответ агента `git.result` (раньше ждал только `git.run.result`).
- docker-compose передаёт VC_GITHUB_APP_* и VC_GITHUB_TOKEN_KEY в Core; шаблон по умолчанию `html`.

## Что выяснили (факты, которых не было в KB)

- Воркеры Core и агента разошлись в конверте ответа git.run; без адаптера Core не получал результат.
- Ключ GitHub App на проде лежит в томе данных Core: /data/secrets/github-app.pem.

## Куда занесено

- docs/kb/protocol.md, docs/kb/machines.md

## Открытые вопросы / что осталось

- Вторая волна Make (создание проекта, форма, перенос мастерских, Pages).
