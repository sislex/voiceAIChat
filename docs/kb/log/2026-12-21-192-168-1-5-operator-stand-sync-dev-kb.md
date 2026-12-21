---
title: operator-stand-sync-dev-kb
date: 2026-12-21
machine: 192-168-1-5
author: sislex
---

# operator-stand-sync-dev-kb

## Что сделано

- Сверены с merge SHA и помечены свежими темы операторских инструментов, backend и UI.

## Что выяснили (факты, которых не было в KB)

- `stand_sync_dev` безопасно синхронизирует чистые копии с `origin/dev`, а изменённые стенды перезапускает через Make.
- Контекст Web перечисляет `web_fetch` и `web_open`, а для Gemma также `web_search`; relay публикует `web_open` только при наличии инструмента у сервиса.

## Куда занесено

- `docs/kb/features/kb-usage.md`
- `docs/kb/server-internals.md`
- `docs/kb/ui.md`

## Открытые вопросы / что осталось

- Нет.
