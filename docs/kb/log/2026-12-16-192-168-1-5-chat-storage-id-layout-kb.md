---
title: chat-storage-id-layout-kb
date: 2026-12-16
machine: 192-168-1-5
author: sislex
---

# chat-storage-id-layout-kb

## Что сделано

- Сверена единая раскладка файлов бесед в Storage и на машинах на merge SHA `101d84f24`.
- Обязательные темы merge-рана сверены с их `areas` и получили актуальный checked SHA.

## Что выяснили (факты, которых не было в KB)

- Журнал мигрирует как папки `chat-<id>`, так и более старые папки по названию беседы; старые физические и виртуальные ссылки остаются алиасами.
- Core не держит отдельную рекомендацию корня: `defaultStorageRoot` использует shared `recommendedMachineStoragePath` для `<home>/.sislexa/storage`.

## Куда занесено

- `docs/kb/server-internals.md`
- `docs/kb/machines.md`
- Сверены существующие записи в `docs/kb/protocol.md` и `docs/kb/features/llm-runners.md`.

## Открытые вопросы / что осталось

- Нет.
