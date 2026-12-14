---
title: chat-generated-attachments-merge-verification
date: 2026-12-13
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# chat-generated-attachments-merge-verification

## Что сделано

- Сверены с merge SHA Storage-backed инструменты чтения, записи и генерации файлов Chat, временный history grant и передача provenance labels.
- Обновлена свежесть затронутых тем и перегенерирован индекс.

## Что выяснили (факты, которых не было в KB)

- Ранее внесённые разделы полностью закрывают шесть заявленных пробелов: `chat_files_read` авторизует каноническую Storage-ссылку напрямую, а `ChatLayout` отвечает за запись и уникальное имя.
- Минимальная текстовая сборка генерирует PNG отдельным учтённым text-only запросом без shell; Core ограничивает фактически выдаваемый набор history-инструментов временным grant.

## Куда занесено

- docs/kb/llm.md
- docs/kb/server-internals.md

## Открытые вопросы / что осталось

- Нет.
