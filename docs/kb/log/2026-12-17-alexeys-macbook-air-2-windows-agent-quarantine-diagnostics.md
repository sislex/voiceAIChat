---
title: windows-agent-quarantine-diagnostics
date: 2026-12-17
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# windows-agent-quarantine-diagnostics

## Что сделано

Уточнена документация ранней проверки целостности `@sislexa/agent` при запуске Core.

## Что выяснили (факты, которых не было в KB)

Проверка выполняется до импорта `server.ts` и загрузки конфигурации, только проверяет наличие файла и не импортирует, не восстанавливает его и не меняет настройки антивируса. Временный fixture теста покрывает исправную установку и отсутствие файла без исполнения его содержимого.

## Куда занесено

- `docs/kb/machines.md`
- `docs/kb/server-internals.md`

## Открытые вопросы / что осталось

Нет.
