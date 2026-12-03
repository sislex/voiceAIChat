---
title: window-preparation-retry-reconciliation
date: 2026-12-02
machine: alexeys-macbook-air-tailae39a6-ts-net
author: alexeyrozhnov
---

# window-preparation-retry-reconciliation

## Что сделано

- Сверено повторное создание headed-browser runner после ошибки и обновлена свежесть серверной темы.
- Уточнена подтверждаемая в Core часть формирования supervised remote-команды.

## Что выяснили (факты, которых не было в KB)

- Ошибка хранится 30 секунд от момента сбоя; следующий запрос подготовки владельца запускает новый ensure, а чтение статуса не запускает его.
- Core перед registry.exec оборачивает supervised-команду через processCommand с process scope.
- Детали dependency-runtime loader и сравнение gzip/Brotli отсутствуют в извлечённом Core и требуют сверки в Kanban-владельце.

## Куда занесено

- docs/kb/server-internals.md
- docs/kb/features/ci-runner.md

## Открытые вопросы / что осталось

- Сверить compression budget exec-stream с исходником Kanban ci-qa-merge; в Core численные выводы не подтверждаются.
