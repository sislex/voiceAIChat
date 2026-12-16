---
title: operator-core-ui-publish-status-kb
date: 2026-12-16
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# operator-core-ui-publish-status-kb

## Что сделано

Уточнена документация диагностики неудачной публикации Core UI в режиме «Оператор» и сверена тестовая тема.

## Что выяснили (факты, которых не было в KB)

`release_train_status` добавляет к исходным 40 строкам задания до 20 строк из указанного `publish-vX.Y.Z-try2.log`, после чего маскирует секреты; недоступный retry-лог не заменяет исходную ошибку.

## Куда занесено

`docs/kb/features/kb-usage.md` и `docs/kb/testing-operations.md`.

## Открытые вопросы / что осталось

Нет.
