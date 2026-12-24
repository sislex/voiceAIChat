---
title: operator-card-rule
date: 2026-12-24
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# operator-card-rule

## Что сделано

- В инструкцию оператора добавлены два правила: карточку создавать сразу, Core UI выпускать одним вызовом.

## Что выяснили (факты, которых не было в KB)

- Локальная модель qwen-3.6 без этих правил перед созданием карточки изучала код и базу знаний (до 15 вызовов) и путала аргументы поезда; опыт лаборатории: 6 из 6 против 3 из 6.

## Куда занесено

- docs/kb/server-internals.md — «Operator instruction: cards and Core UI release (2026-12-24)»
