---
title: plan-browser-kb-refresh
date: 2026-12-28
machine: macmini-m5
author: unknown
---

# plan-browser-kb-refresh

## Что сделано

- Сверены обязательные темы с merge SHA и уточнено описание браузерной проверки ролевого плана.

## Что выяснили (факты, которых не было в KB)

- Интерактивные права выдаются только preview MCP этапа read; прочие сервисы остаются read-only, а проверенный SHA фиксирует Core.
- Preview рабочей копии использует существующий supervisor и реестр в Git admin; уборка адресуется по плану, а не по порту или каталогу.

## Куда занесено

- docs/kb/server-internals.md (через существующий fragment)
- review records: architecture, features/ci-runner, llm, machines, server-internals

## Открытые вопросы / что осталось

- Нет.
