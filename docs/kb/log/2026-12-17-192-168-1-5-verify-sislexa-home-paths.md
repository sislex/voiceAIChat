---
title: verify-sislexa-home-paths
date: 2026-12-17
machine: 192-168-1-5
author: sislex
---

# verify-sislexa-home-paths

## Что сделано

- Сверены с merge SHA выбор Core data directory, перенос legacy storage и хранение Project Preview state.
- Проверено, что Compose явно задаёт `VC_DATA_DIR=/data` и не запускает домашнюю миграцию.

## Что выяснили (факты, которых не было в KB)

- При legacy symlink Core создаёт новый symlink на разрешённое хранилище; существующий `~/.sislexa/server` всегда приоритетнее legacy path.
- Preview state хранится на машине в `~/.sislexa/agent/data/project-previews`; legacy directory переносится только при отсутствии нового.

## Куда занесено

- `docs/kb/server-internals.md`
- `docs/kb/deploy.md`

## Открытые вопросы / что осталось

- Нет.
