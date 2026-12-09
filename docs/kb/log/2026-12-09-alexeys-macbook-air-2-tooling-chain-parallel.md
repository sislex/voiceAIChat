---
title: tooling-chain-parallel
date: 2026-12-09
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# tooling-chain-parallel

## Что сделано

- Гейт запускает части цепочки `test:tooling` одновременно (`parallelChain` в `scripts/full-gate.mjs`); вывод каждой части показывается целиком по порядку, код возврата — первой упавшей части.

## Что выяснили (факты, которых не было в KB)

- На m6 цепочка шла 108 с последовательно и 53 с одновременно.
- Нижняя граница — файл `scripts/dev-stand-local.test.mjs`: 52 с в одиночку, тесты внутри идут по очереди. `scripts/browser-ui-release.test.mjs` — 33 с. Остальные файлы первой группы вместе — 20 с.
- Число воркеров `node --test` на время не влияет (проверено `--test-concurrency=24`).

## Куда занесено

- docs/kb/testing-operations.md — раздел «Tooling chain runs its parts at the same time».

## Открытые вопросы / что осталось

- Разделить или ускорить `dev-stand-local.test.mjs` и `browser-ui-release.test.mjs`.
