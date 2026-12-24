---
title: model-runner-web-billing-kb-gap
date: 2026-12-24
machine: 192-168-1-5
author: sislex
---

# model-runner-web-billing-kb-gap

## Что сделано

- Дополнен раздел проверок Model API причиной регрессии Web-биллинга и устройством тестовой фикстуры.

## Что выяснили (факты, которых не было в KB)

- После удаления `gemma-4-31b-direct` в `b107ffee5` неизвестный ID нормализовался в `default`, поэтому Web grant оставлял нативный поиск включённым и не создавал отдельный Haiku-поиск.
- В production-каталоге Gemma больше нет после `197801d1f`; тест временно регистрирует модель и удаляет её через общий `afterEach` cleanup.

## Куда занесено

- `docs/kb/testing-operations.md#stand-model-api-regression-checks`

## Открытые вопросы / что осталось

- Нет.
