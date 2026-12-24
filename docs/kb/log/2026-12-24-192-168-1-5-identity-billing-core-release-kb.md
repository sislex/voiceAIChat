---
title: identity-billing-core-release-kb
date: 2026-12-24
machine: 192-168-1-5
author: sislex
---

# identity-billing-core-release-kb

## Что сделано

- Сверены два обязательных пробела KB для выпуска Identity/Billing и Core.
- Дополнена инструкция read-only проверки готовности Core-only выпуска.

## Что выяснили (факты, которых не было в KB)

- `createJournal` с `apps: ['core']` не выбирает владельцев и игнорирует их несвязанные ошибки, но требует успешных общих prerequisites и данных Core.
- Упаковщик Shared читает manifest и lock-файл из выбранного Git-коммита через `git show`, поэтому новую Identity baseline проверяют после коммита.

## Куда занесено

- `docs/kb/deploy.md`
- `docs/kb/testing-operations.md`

## Открытые вопросы / что осталось

- Нет.
