---
title: runner-status-summary
date: 2026-12-24
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# runner-status-summary

## Что сделано

- `runner_status` отдаёт готовый вывод (`summary`): версии по контейнерам, где нет входа, заключение словами.
- Инструкция оператора отправляет ошибки входа моделей сначала в `runner_status`.

## Что выяснили (факты, которых не было в KB)

- Локальная qwen-3.6 по таблице контейнеров назвала не те контейнеры без входа, а на вопрос об «OAuth session expired» 23 раза искала в базе знаний и не ответила.

## Куда занесено

- docs/kb/server-internals.md — раздел о выводе runner_status
