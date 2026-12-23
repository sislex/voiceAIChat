---
title: operator-status-probes
date: 2026-12-24
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# operator-status-probes

## Что сделано

- Инструменты оператора `runner_status` и `local_models`; `machine_stands` показывает версию и коммит Core стенда.

## Что выяснили (факты, которых не было в KB)

- Слабая модель (luna) не читает заметки оператора и не находит версию раннера и модели Ollama командами: нужен инструмент с одним вызовом.
- `machine_stands` на Windows-машине отвечает `stand_agent_failed`: команда рассчитана на POSIX-оболочку и раскладку `~/.sislexa`.

## Куда занесено

- docs/kb/server-internals.md — раздел «Instruction laboratory», подраздел о проверках состояния
