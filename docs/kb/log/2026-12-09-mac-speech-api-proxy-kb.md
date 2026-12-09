---
title: speech-api-proxy-kb
date: 2026-12-09
machine: mac
author: sislex
---

# speech-api-proxy-kb

## Что сделано

- Сверены и уточнены два пробела БЗ по speech API: использование models-токенов и сохранение префикса прокси клиентами речи.

## Что выяснили (факты, которых не было в KB)

- Закреплённая Identity понимает models-authority только по префиксу API моделей; Core подставляет эквивалентный model-health URL, а затем сам проверяет scope, tenant и тариф речи.
- STT для HTTP и WebSocket и TTS для всех HTTP-операций удаляют начальный slash runner-пути перед разрешением относительно base URL, поэтому `/api/speech-runner/v1/{kind}` не теряется.

## Куда занесено

- docs/kb/stt-tts.md

## Открытые вопросы / что осталось

- Нет.
