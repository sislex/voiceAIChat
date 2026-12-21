---
title: storage-builder-preflight-kb
date: 2026-12-21
machine: 192-168-1-5
author: sislex
---

# storage-builder-preflight-kb

## Что сделано

Уточнено поведение проверки сборщика Storage до операторского подтверждения.

## Что выяснили (факты, которых не было в KB)

`release_preflight` проверяет ReleaseBridge и не гарантирует готовность Docker на машине сборки. `image_build_push` отдельно проверяет launcher, Docker CLI, API и Buildx; `docker info` использует активный контекст и не привязан в коде к `~/.docker/run/docker.sock`. Проверка не запускает сервисы и не затрагивает операции без Docker.

## Куда занесено

- [Использование базы знаний](../features/kb-usage.md#режим-оператор)
- [Внутренности сервера](../server-internals.md#operator-make-stands)

## Открытые вопросы / что осталось

Нет.
