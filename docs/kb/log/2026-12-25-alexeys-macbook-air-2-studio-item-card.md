---
title: studio-item-card
date: 2026-12-25
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# studio-item-card

## Что сделано

- Карточка кубика Студии ИИ: `GET /api/studio/items/:id/composition` (зависимости, циклы, конфликты, предпросмотр блока и сверка со снимком попытки).
- Версии и черновики единым видом: `…/versions`, `…/versions/:rev`, `…/versions/diff`, `PUT …/draft`, `POST …/publish`, `POST …/rollback`; история общих модов теперь сохраняется при каждом изменении.

## Что выяснили (факты, которых не было в KB)

- До этой правки `shared_modes` хранил только текущий JSON и номер версии; прежние редакции модов не восстановить.

## Куда занесено

- docs/kb/server-internals.md
- docs/kb/data-auth.md

## Открытые вопросы / что осталось

-
