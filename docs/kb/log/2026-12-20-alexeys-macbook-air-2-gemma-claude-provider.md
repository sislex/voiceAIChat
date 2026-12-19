---
title: gemma-claude-provider
date: 2026-12-20
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# gemma-claude-provider

## Что сделано

- Gemma 4 31B (m5) добавлена в список моделей Claude: `claude:gemma-4-31b`, нулевая цена.
- Окно контекста Gemma в подсказке заполнения исправлено на 131 072.

## Что выяснили (факты, которых не было в KB)

- Через Claude Code обычный чат отправляет Gemma около 1,1 тыс. токенов против 7,4 тыс. через Codex и отвечает потоком.
- Тестовая обвязка REST выдаёт идентификаторы вида `id-3`, поэтому маршруты не должны требовать UUID.

## Куда занесено

- docs/kb/llm.md

## Открытые вопросы / что осталось

- В `VC_CHAT_MODELS` прода нужно добавить `claude:gemma-4-31b`.
