---
title: tool-conversation-file-layout-kb
date: 2026-12-12
machine: mac
author: alexeyrozhnov
---

# tool-conversation-file-layout-kb

## Что сделано

- Сверена раскладка файлов бесед по пространствам инструментов и папкам бесед на merge SHA.
- Обновлены файловые темы и обязательные метки свежести; индекс KB перегенерирован.

## Что выяснили (факты, которых не было в KB)

- В remote OAuth режиме миграция владельца ставится в очередь при его первом авторизованном запросе, потому что Storage token exchange требует контекста запроса.
- Legacy-пространства с shares не переносятся в папку: Storage не поддерживает folder ACL, поэтому идентификаторы доступов остаются в отчёте, а панель возвращает файлы через `legacySpaces`.

## Куда занесено

- `docs/kb/server-internals.md`
- `docs/kb/protocol.md`

## Открытые вопросы / что осталось

- Метки `attached`/`generated` остаются отдельной задачей Storage; точка происхождения уже централизована в `ChatLayout.write`.
