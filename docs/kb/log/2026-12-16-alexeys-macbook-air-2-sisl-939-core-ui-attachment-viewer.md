---
title: sisl-939-core-ui-attachment-viewer
date: 2026-12-16
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# sisl-939-core-ui-attachment-viewer

## Что сделано

- Дополнена тема Core UI сведениями о ленивой загрузке просмотрщика вложений и проверенном размере production index-чанка.

## Что выяснили (факты, которых не было в KB)

- `StorageAttachment` загружает публичный entry `FileViewer` только при открытии вложения; entry сохраняет стили workspace в lazy-чанке.
- Диалог загрузки можно закрыть, ошибка импорта допускает повтор, а просмотр папок продолжает использовать общий `FileViewer`.
- Production-отчёт фиксирует 911278 байт при лимите 913000.

## Куда занесено

- `docs/kb/ui.md`

## Открытые вопросы / что осталось

- Нет.
