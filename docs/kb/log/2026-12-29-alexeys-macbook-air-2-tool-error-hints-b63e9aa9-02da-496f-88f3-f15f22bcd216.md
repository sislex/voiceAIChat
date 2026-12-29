---
title: tool-error-hints
date: 2026-12-29
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# tool-error-hints

## Что сделано

- `grep` машины понимает `A|B`, при неудаче ищет тот же текст буквально.
- `edit` с пустым `oldString` создаёт файл, при неточном тексте показывает похожее место.

## Что выяснили (факты, которых не было в KB)

- Без `-E` шаблон `A|B` молча ничего не находил, и модель считала, что кода нет.
- Причины отказов инструментов лежат в `turn_stage_snapshots`, в `turn_stages.error_message` их нет.

## Куда занесено

- docs/kb/llm.md

## Открытые вопросы / что осталось

- Ошибки аргументов `stand_files` (лишние ключи, `op` вместо `action`).
