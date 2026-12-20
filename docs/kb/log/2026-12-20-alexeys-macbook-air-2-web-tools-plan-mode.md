---
title: web-tools-plan-mode
date: 2026-12-20
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# web-tools-plan-mode

## Что сделано

- Ход «только инструменты» (Web в режиме Chat, файлы чата) уходит раннеру в режиме `default`, а не в запасном `plan`.

## Что выяснили (факты, которых не было в KB)

- На минимальном стенде без машины Core ставил ходу `plan`, и Claude CLI отклонял вызовы `mcp__web__web_fetch` и `mcp__web__web_open` («Cannot call … while in plan mode»); встроенный WebSearch при этом работал.
- План, выбранный пользователем в беседе или в личных настройках, сохраняется.

## Куда занесено

- docs/kb/llm.md
