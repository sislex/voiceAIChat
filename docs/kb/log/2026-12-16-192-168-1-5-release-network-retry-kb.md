---
title: release-network-retry-kb
date: 2026-12-16
machine: 192-168-1-5
author: sislex
---

# release-network-retry-kb

## Что сделано

- Сверены сетевые Git-повторы и сигнал раннего отказа production-деплоя.
- Закрыты поисковые пробелы по release, gate, disk preflight, operator и task preparation.

## Что выяснили (факты, которых не было в KB)

- Подтверждённый pre-switch отказ возвращает 78 и `VC_DEPLOY_FAILED_BEFORE_SWITCH`.
- Повтор той же версии допускается только по `deploy.failed_before_switch` после проверок SHA и истории публикаций.

## Куда занесено

- `docs/kb/deploy.md`, `docs/kb/features/releases.md`, `docs/kb/features/release-composition.md`.
- `docs/kb/testing-operations.md`, `docs/kb/features/kb-usage.md`, `docs/kb/protocol.md`, `docs/kb/features/task-preparation.md`.

## Открытые вопросы / что осталось

- Нет.
