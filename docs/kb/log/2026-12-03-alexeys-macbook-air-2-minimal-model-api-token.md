---
title: minimal-model-api-token
date: 2026-12-03
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# minimal-model-api-token

## Что сделано

- Минимальная сборка (minimal:dev/prod) берёт модели через API прод-Core по токену с полным доступом вместо LLM runner: `--model-api-token-file` (голый токен или `.env` тонкого клиента), `--model-api-ca`.

## Что выяснили (факты, которых не было в KB)

- Прод-Core отдаёт контракт раннера на `/api/model-runner/v1/*`; полный токен пользователя проходит `/models` и `/health`.

## Куда занесено

- docs/kb/deploy.md, deploy/public/README.md

## Открытые вопросы / что осталось

- Нет.
