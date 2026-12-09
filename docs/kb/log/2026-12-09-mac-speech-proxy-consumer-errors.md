---
title: speech-proxy-consumer-errors
date: 2026-12-09
machine: mac
author: sislex
---

# speech-proxy-consumer-errors

## Что сделано

- Дополнено описание обработки запрещённых административных операций потребителем speech proxy.

## Что выяснили (факты, которых не было в KB)

- `RemoteSttClient` и `RemoteTtsClient` возвращают HTTP 403 как обычную ошибку операции.
- `ModelDownloadManager` переводит загрузку в состояние `error`, отправляет `stt.downloadError` и не отправляет `stt.downloadDone`; разрешённые операции после отказа остаются доступны.

## Куда занесено

- `docs/kb/stt-tts.md`, раздел `Speech API proxy`.

## Открытые вопросы / что осталось

- Нет.
