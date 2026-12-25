---
title: studio-lab-model-replay-kb
date: 2026-12-26
machine: macmini-m5
author: unknown
---

# studio-lab-model-replay-kb

## Что сделано

- Verified the Studio shop, Lab runner, turn manager and remote model client against merge SHA 66fa1ad82.
- Added focused KB fragments for the five reported knowledge gaps and refreshed their review records.

## Что выяснили (факты, которых не было в KB)

- Cart snapshot validation shares the chat-title parser and permits announcements only before one final cart command.
- Lab isolation owns the solution model, propagates admission errors, and bounds replay and demo-read stages.
- A missing tool transit declaration fails locally before a private MCP grant can be sent.

## Куда занесено

- docs/kb/server-internals.md
- docs/kb/llm.md
- docs/kb/features/llm-runners.md

## Открытые вопросы / что осталось

- Live Model API acceptance still depends on a stand with configured tool transit.
