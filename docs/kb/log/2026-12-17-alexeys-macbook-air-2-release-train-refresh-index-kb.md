---
title: release-train-refresh-index-kb
date: 2026-12-17
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# release-train-refresh-index-kb

## Что сделано

- Сверены обработчики конфликтов Core release train и их временные Git-фикстуры.
- Обновлена свежесть тем deploy, conventions и testing-operations.

## Что выяснили (факты, которых не было в KB)

- Перед Core gate одиночный конфликт производного индекса БЗ пересобирается, а остальные конфликты и ошибка генератора отменяют rebase.
- Поздний retry Core push разрешает только frontmatter-конфликты верхнеуровневых KB-тем, сохраняет метаданные dev и пересобирает индекс.

## Куда занесено

- docs/kb/deploy.md
- docs/kb/testing-operations.md

## Открытые вопросы / что осталось

- Нет.
