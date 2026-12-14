---
title: extra-test-group
date: 2026-12-09
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# extra-test-group

## Что сделано

- Заведена группа тестов «экстра» (`extra-tests.json`): `runProcesses`, `fileStorage/streaming`, `dev-stand-local`, `browser-ui-release`. В гейтах и полных прогонах они не идут, запуск — `npm run test:extra`.
- Правка, которая затрагивает такой тест или код под ним, по-прежнему его запускает (быстрый гейт выставляет `VC_EXTRA_TESTS=1`).
- Покрытие считается вместе с группой.

## Что выяснили (факты, которых не было в KB)

- `scripts/vendor-archives.test.mjs` падает на чистом origin/dev без локальных архивов владельцев (до этой правки тоже).

## Куда занесено

- docs/kb/testing-operations.md — раздел «Extra test group».

## Открытые вопросы / что осталось

- Нет. Решение владельца: группа запускается только по его просьбе, без расписания.
