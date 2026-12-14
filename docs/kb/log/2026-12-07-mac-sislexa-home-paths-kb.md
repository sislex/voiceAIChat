---
title: sislexa-home-paths-kb
date: 2026-12-07
machine: mac
author: sislex
---

# sislexa-home-paths-kb

## Что сделано

- Сверены общие пути minimal/public-build/local stand и их регрессионные тесты на merge SHA.
- Уточнены темы deploy и testing-operations, обновлены freshness-метаданные и индекс.

## Что выяснили (факты, которых не было в KB)

- `minimal.mjs` разрешает workspace один раз, использует его при подготовке компонентов и model API defaults, затем передаёт public-build нормализованный `--workspace <path>`.
- Путь можно проверить изолированно командой `node --test scripts/minimal.test.mjs`; тест не запускает локальный стенд.

## Куда занесено

- docs/kb/deploy.md
- docs/kb/testing-operations.md

## Открытые вопросы / что осталось

- Нет.
