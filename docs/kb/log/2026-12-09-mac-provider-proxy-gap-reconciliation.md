---
title: provider-proxy-gap-reconciliation
date: 2026-12-09
machine: mac
author: sislex
---

# provider-proxy-gap-reconciliation

## Что сделано

Сверены четыре обязательных пробела merge-рана с реализацией provider proxy,
учётом Billing, регистрацией маршрутов и вычислением speech capabilities.

## Что выяснили (факты, которых не было в KB)

Provider usage проходит отдельный путь `ChatAccounting.provider`, но остаётся в
общем token-attributed outbox; CLI gateway suffixes передаются без трансляции.
Удалённые STT/TTS отключают только стандартный локальный memory threshold, а
явные `VC_MIN_MEM_STT/TTS` сохраняют силу.

## Куда занесено

- docs/kb/llm.md
- docs/kb/agent-api-access.md
- docs/kb/server-internals.md
- docs/kb/stt-tts.md

## Открытые вопросы / что осталось

Нет.
