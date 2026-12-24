---
title: chat-image-edit-source
date: 2026-12-24
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# chat-image-edit-source

## Что сделано

- Инструмент `chat_image_generate` принимает `source` — картинку беседы; модель рисования получает её как визуальный вход, а Core вставляет исходные пиксели в результат.

## Что выяснили (факты, которых не было в KB)

- Раннер прода до 0.3.26 не объявлял `capabilities.inputImages` и не передавал картинки в запуск Codex без инструментов, поэтому путь картинок через API моделей не работал совсем.
- Через API моделей приходит только текст: перекрасить объект внутри фотографии так нельзя, можно рамку, подпись, пометки, обрезку.

## Куда занесено

- docs/kb/server-internals.md — «Changing a conversation picture (2026-12-24)»
