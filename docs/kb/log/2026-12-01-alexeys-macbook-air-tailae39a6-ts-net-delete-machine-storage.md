---
title: delete-machine-storage
date: 2026-12-01
machine: alexeys-macbook-air-tailae39a6-ts-net
author: alexeyrozhnov
---

# delete-machine-storage

## Что сделано

- Добавлен `DELETE /api/agents/:id/storages/:storageId`: удаляет неиспользуемую запись хранилища машины, иначе 409 `storage_in_use` со списком `usedBy`.

## Что выяснили (факты, которых не было в KB)

- Устаревшая первая запись хранилища m2 (`/Users/alexrozhnov/ChatAI`) ломала Kanban, который брал `storages[0]`; удалить её было нечем.

## Куда занесено

- docs/kb/machines.md#постоянное-хранилище-машины

## Открытые вопросы / что осталось

- Кнопки удаления в Core UI нет.
