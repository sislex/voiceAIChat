---
title: dev-release-minimal-gate
date: 2026-12-06
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# dev-release-minimal-gate

## Что сделано

- Решение владельца: на прод только дев-релизы с минимальным набором тестов.
- Команда `npm run gate:dev-release`: typecheck, проверка артефакта Core UI, смоук-тест сервера (~13 с локально).
- `fastReleaseTestCommand` проекта Sislexa = `npm run gate:dev-release`.

## Что выяснили (факты, которых не было в KB)

- `server.test.ts` (18 тестов) проходит за ~4 с и проверяет, что сервер собирается и отвечает.

## Куда занесено

- docs/kb/deploy.md

## Открытые вопросы / что осталось

- Замерить первый выпуск в этом режиме.
