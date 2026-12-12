---
title: chat-generated-attachments-kb
date: 2026-12-13
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# chat-generated-attachments-kb

## Что сделано

- Уточнена документация Storage-backed инструментов файлов и изображений Chat.

## Что выяснили (факты, которых не было в KB)

- `chat_files_read` проверяет канонический Storage reference и принадлежность chat-space текущей беседе; `ChatLayout` участвует в записи, а не в доверии входному пути чтения.
- Claude и Codex подключают history MCP через `historyMcpUrl`, но автоодобрение организовано по-разному; окончательный набор инструментов ограничивает временный grant Core.

## Куда занесено

- docs/kb/server-internals.md
- docs/kb/llm.md

## Открытые вопросы / что осталось

- Нет.
