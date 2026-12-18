---
title: operator-prod-disk-compat
date: 2026-12-19
machine: 192-168-1-5
author: sislex
---

# operator-prod-disk-compat

## Что сделано

- Закрыты два пробела БЗ о совместимости `prod_disk` и обновлении установленного helper.

## Что выяснили (факты, которых не было в KB)

- В `d2e1071d7` нет команды `disk`, поэтому default case возвращает `usage` с кодом 2.
- Новый deploy атомарно обновляет helper после проверок runtime; Core делает один read-only fallback только для legacy `usage`.

## Куда занесено

- `docs/kb/testing-operations.md`
- `docs/kb/features/kb-usage.md`, раздел «Режим „Оператор“»

## Открытые вопросы / что осталось

- Нет.
