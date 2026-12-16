---
title: storage-path-locale-order
date: 2026-12-16
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# Storage path locale order

## Что сделано

- Сверен контракт сортировки файлов координатора Storage.
- Повторно сверены обязательные темы backend и testing с merge SHA.

## Что выяснили (факты, которых не было в KB)

- `listEntries` сортирует пути через `localeCompare` без фиксированной локали,
  поэтому взаимный порядок латиницы и кириллицы зависит от локали Node.js.

## Куда занесено

- `docs/kb/architecture.md`, раздел File storage service.

## Открытые вопросы / что осталось

- Отдельный порядок `/search` в этой рабочей копии не представлен и в KB не записан.
