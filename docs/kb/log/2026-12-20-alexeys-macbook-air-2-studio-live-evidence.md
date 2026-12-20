---
title: studio-live-evidence
date: 2026-12-20
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# studio-live-evidence

## Что сделано

- Сверка режима «настоящий проект» Студии больше не требует буквального совпадения ответа чата с сохранённым отчётом.

## Что выяснили (факты, которых не было в KB)

- На стенде 25273 серия из 14 сценариев на gpt-6.2-sol дала 0 из 14 (Studio API 422): модель верно вызывала studio_read и studio_submit, но Codex добавлял вступительную фразу, а чат в режиме «План» оборачивал ответ в блок questions.

## Куда занесено

- docs/kb/server-internals.md
