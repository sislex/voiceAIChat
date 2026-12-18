---
title: operator-stand-merge-readiness
date: 2026-12-18
machine: 192-168-1-5
author: sislex
---

# operator-stand-merge-readiness

## Что сделано

Сверены с кодом и дополнены темы о проверке готовности стенда к слиянию.

## Что выяснили (факты, которых не было в KB)

Оператор находит checkout с правками через `make_stands`, проверяет `node_modules`
и запускает в нём `npm run typecheck` и `npm run test:files -- <files>`.
Прямой запуск Vitest запрещён; итог разделяет успешные, упавшие и незапущенные проверки.

## Куда занесено

- `docs/kb/features/kb-usage.md`
- `docs/kb/server-internals.md`

## Открытые вопросы / что осталось

Нет.
