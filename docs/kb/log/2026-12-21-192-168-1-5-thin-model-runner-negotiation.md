---
title: thin-model-runner-negotiation
date: 2026-12-21
machine: 192-168-1-5
author: sislex
---

# thin-model-runner-negotiation

## Что сделано

Уточнено описание согласования тонкого текстового режима между очередью Core,
публичным API моделей и удалённым LLM runner. Обязательные темы сверены на merge SHA.

## Что выяснили (факты, которых не было в KB)

Проверка происходит на двух границах: model-runner отклоняет некорректный replace
до запуска, а RemoteLlmClient перед отправкой фильтрует режим по provider,
textOnly и capability назначения. Отсутствие capability не является ошибкой.

## Куда занесено

- docs/kb/server-internals.md
- docs/kb/features/llm-runners.md
- docs/kb/protocol.md
- docs/kb/shared.md

## Открытые вопросы / что осталось

Нет.
