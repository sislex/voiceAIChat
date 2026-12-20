---
title: gemma-direct
date: 2026-12-20
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# gemma-direct

## Что сделано

- В каталог Claude добавлена модель `gemma-4-31b-direct`: раннер сам обращается к Gemma на m5, без Codex CLI и Claude Code, с инструментами MCP ядра.
- Три варианта Gemma помечены в списке моделей: через Codex, через Claude, напрямую.

## Что выяснили

- Прямой вариант не сообщает id сессии, поэтому ядро каждый ход присылает всю историю.
