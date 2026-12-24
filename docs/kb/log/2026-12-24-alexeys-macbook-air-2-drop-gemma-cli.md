---
title: drop-gemma-cli
date: 2026-12-24
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# drop-gemma-cli

## Что сделано

- Из каталогов Claude и Codex убрана `gemma-4-31b` (решение владельца 24.12); единственная локальная модель — `qwen-3.6-35b-a3b-direct`.

## Что выяснили (факты, которых не было в KB)

- Gemma через Claude Code и через Codex отвечала 194–205 с на короткий вопрос и вытесняла qwen из памяти m5: ход qwen в это время падал «не прислал первое событие модели за 90 с».

## Куда занесено

- docs/kb/llm.md — конец раздела о локальных моделях
