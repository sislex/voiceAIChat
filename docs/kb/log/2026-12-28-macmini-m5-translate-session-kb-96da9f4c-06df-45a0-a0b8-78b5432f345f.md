---
title: translate-session-kb
date: 2026-12-28
machine: macmini-m5
author: unknown
---

# translate-session-kb

## Что сделано

- Сверены с кодом сессионные маршруты живого перевода, доступ, лимиты и общий речевой прокси.
- Уточнена граница Core и вынесенного тонкого клиента.

## Что выяснили (факты, которых не было в KB)

- `/api/translate/v1/session` работает по пользовательской сессии независимо от внешнего speech API.
- Для сессии нужны `voice.stt` и `voice.tts`; на пользователя допускаются два соединения.
- Core UI owner не находится в этом checkout, поэтому его upgrade-handler здесь нельзя подтвердить исходником.

## Куда занесено

- docs/kb/stt-tts.md
- docs/kb/protocol.md
- docs/kb/server-internals.md
- docs/kb/clients.md

## Открытые вопросы / что осталось

- При изменении thin-client proxy повторно сверить сохранение `/api/translate/` пути в owner-репозитории Core UI.
