---
title: storage-on-m6
date: 2026-12-09
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# storage-on-m6

## Что сделано

- Файловое хранилище прода перенесено на m6: сервис и узел работают там нативно, метаданные в SQLite, 20 записей и 33 файла скопированы и сверены. Прод (Core и Caddy) направлен на m6 через Tailscale файлом `/etc/voicechat/storage-external.yml`.
- Проверено через Core прода: список, загрузка, скачивание с совпадением содержимого, удаление.

## Что выяснили (факты, которых не было в KB)

- tailscaled на m6 в пользовательском режиме: исходящие в tailnet возможны только через `tailscale nc`, поэтому к Core прода ходит локальный форвардер.
- Ручное пересоздание `voicechat` на проде требует `VC_RELEASE_VERSION` и `VC_RELEASE_COMMIT` в окружении.
- Маршрута `/internal/v1/tokens/introspect` у Identity прода нет (404) — так было и до переноса.

## Куда занесено

- docs/kb/deploy.md — раздел «Production storage runs on m6».

## Открытые вопросы / что осталось

- ImageMagick на m6 (превью картинок отключены).
- Вход в хранилище через браузер целиком не прокликан, проверены его части.
