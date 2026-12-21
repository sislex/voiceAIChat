---
title: release-plan-blockers-kb
date: 2026-12-21
machine: 192-168-1-5
author: sislex
---

# release-plan-blockers-kb

## Что сделано

- Сверена и описана безопасная диагностика блокировки Core-only release.
- Закрыты адресные пробелы по режиму Оператора и task gate dev lane.

## Что выяснили (факты, которых не было в KB)

- `createJournal` перечисляет только имена неуспешных prerequisites и `missing core`; launcher передаёт эту очищенную причину в `release_train_status`.
- `gate:task` строит ограниченный план по diff с базой, лимитами 1000 тестов и 300 секунд; полный, browser, system и owner gates остаются на promotion.

## Куда занесено

- docs/kb/deploy.md
- docs/kb/features/kb-usage.md
- docs/kb/testing-operations.md

## Открытые вопросы / что осталось

- Нет.
