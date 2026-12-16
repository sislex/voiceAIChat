---
title: minimal-junction-kb
date: 2026-12-16
machine: 192-168-1-5
author: sislex
---

# minimal-junction-kb

## Что сделано

- Сверены исправление точки входа minimal CLI и его регрессионные тесты на merge SHA.
- Уточнены контракты запуска через junction/symlink, безопасного импорта и task gate для dev lane.

## Что выяснили (факты, которых не было в KB)

- `minimal.mjs` сравнивает физические пути через `realpathSync.native`; ошибка разрешения означает импорт, а не запуск CLI.
- `gate:task` требует явный `--base <sha>` и оставляет исключённые полные проверки promotion-гейту.

## Куда занесено

- `docs/kb/deploy.md`
- `docs/kb/testing-operations.md`

## Открытые вопросы / что осталось

- Нет.
