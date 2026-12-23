---
title: stand-command-windows
date: 2026-12-24
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# stand-command-windows

## Что сделано

- Команда обнаружения стендов передаётся одной строкой: программа сжата и закодирована base64.

## Что выяснили (факты, которых не было в KB)

- Агент Windows передаёт команду в Git Bash через cmd с пределом 8191 символ: программа в 9 КБ обрезалась, `machine_stands` на ПК отвечал `stand_agent_failed`.
- Программа ищет стенды только в `~/.sislexa`; минимальный стенд с `--workspace` в другой папке (ПК, `F:\ChatAI`) в список не попадает.

## Куда занесено

- docs/kb/server-internals.md — раздел о передаче команды стенда
