---
title: operator-release-ship
date: 2026-12-24
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# operator-release-ship

## Что сделано

- Инструменты оператора `release_ship` (выпустить и выложить одним вызовом) и `release_ship_status`.

## Что выяснили (факты, которых не было в KB)

- Локальная модель qwen-3.6 проходит цепочку из пяти инструментов выпуска 2 раза из 6 (sol и terra — 6 из 6): останавливается после чтения, зовёт несуществующие инструменты.
- Выкладка перезапускает Core, поэтому состояние цепочки в памяти не доживает до конца: итог выводится из журнала оператора и списка выпусков.

## Куда занесено

- docs/kb/server-internals.md — «Operator: release and deploy in one call (2026-12-24)»
