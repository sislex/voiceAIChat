---
title: studio-replay-kb
date: 2026-12-26
machine: macmini-m5
author: unknown
---

# studio-replay-kb

## Что сделано

- Сверены изменения Studio replay, Lab model resolution, tool-result checks и pin Core UI с merge SHA.
- Обновлены review-записи затронутых тем и локальный индекс.

## Что выяснили (факты, которых не было в KB)

- Карантин требует полного снимка исходного хода; инфраструктурный trial без оценённого решения не расходует попытку.
- Lab сохраняет однозначный полный model ID и проверяет успешный результат инструмента, а не упоминание в ответе.
- В package.json и package-lock.json закреплён Core UI 1.5.150.

## Куда занесено

- docs/kb/fragments/server-internals.md/2026-12-26-c992da44-dcd2-4f1f-ad1b-1d25d1b6b4e1.md
- docs/kb/fragments/testing-operations.md/2026-12-26-9323f440-3ae6-4e20-82a6-72d0004f4696.md
- Сопутствующие контракты описаны во фрагментах admin-app, deploy, protocol и shared этого merge.

## Открытые вопросы / что осталось

- Живая browser acceptance требует настроенного Model API token.
