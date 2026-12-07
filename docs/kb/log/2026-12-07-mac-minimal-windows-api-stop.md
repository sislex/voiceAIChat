---
title: minimal-windows-api-stop
date: 2026-12-07
machine: mac
author: sislex
---

# minimal-windows-api-stop

## Что сделано

- Сверены с merge-кодом поведение minimal, управление dev-supervisor, безопасная диагностика ChatAccounting и TTS-ожидания settings E2E.
- Обновлена свежесть затронутых тем и перегенерирован индекс.

## Что выяснили (факты, которых не было в KB)

- Minimal сохраняет рабочую API-конфигурацию, затем ищет токен в проектном и thin-client `.env`, а без токена прекращает запуск.
- Dev preflight проверяет IPv4/IPv6-порты; foreground и detached режимы используют один PID-файл, а Windows-остановка завершает дерево процессов.
- ChatAccounting пишет только разрешённый код причины и статус; произвольные тексты ошибок не попадают в журнал.
- HTTP 503 от TTS runner даёт retryable `runner_unavailable`, а не диагностику нехватки памяти.

## Куда занесено

- `docs/kb/deploy.md`
- `docs/kb/data-auth.md`
- `docs/kb/testing-operations.md`

## Открытые вопросы / что осталось

- Нет.
