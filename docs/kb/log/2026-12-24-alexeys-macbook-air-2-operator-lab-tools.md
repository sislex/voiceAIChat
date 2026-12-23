---
title: operator-lab-tools
date: 2026-12-24
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# operator-lab-tools

## Что сделано

- Оператор получил инструменты лаборатории: `lab_experiment_start` и `lab_experiment_status`.
- Проверка спецификации вынесена в `checkLabSpec`, её используют и REST-маршрут, и инструмент.

## Что выяснили (факты, которых не было в KB)

- Локальные модели m5 (`*-direct`) в спецификации идут через provider `claude`; с `codex` отвечает другая модель, и прогон помечается ошибкой.

## Куда занесено

- docs/kb/server-internals.md — раздел «Instruction laboratory», инструменты оператора
