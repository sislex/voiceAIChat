---
title: minimal-one-command
date: 2026-12-03
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# minimal-one-command

## Что сделано

- Минимальная Sislexa одной командой на macOS, Linux и Windows: `npm run minimal:dev`, `npm run minimal:prod`, `npm run minimal:stop`.

## Что выяснили (факты, которых не было в KB)

- `public:docker:down` удаляет тома; для остановки с сохранением данных добавлен `docker-stop`.
- На Windows npm/npx — это .cmd (нужна оболочка), групп процессов POSIX нет — остановка через `taskkill /T`.

## Куда занесено

- docs/kb/deploy.md, deploy/public/README.md

## Открытые вопросы / что осталось

- На Windows проверено только по коду, не запуском.
