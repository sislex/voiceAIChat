---
title: claude-input-images-strict-kb
date: 2026-12-24
machine: 192-168-1-5
author: sislex
---

# claude-input-images-strict-kb

## Что сделано

- Сверены изменения llm-runner 0.3.27 и обязательные Core-темы на merge SHA.
- Закрыты пробелы о Claude visual input и scoped strict KB check.

## Что выяснили (факты, которых не было в KB)

- Claude получает сохранённые PNG, JPEG, GIF и WebP в первом stream-json сообщении без включения инструментов.
- Пустой task diff не скрывает устаревшую тему, если её `areas` изменились в target branch.

## Куда занесено

- `docs/kb/features/llm-runners.md`
- `docs/kb/conventions.md`
- После сверки обновлена свежесть `architecture.md` и `testing-operations.md`.

## Открытые вопросы / что осталось

- Нет.
