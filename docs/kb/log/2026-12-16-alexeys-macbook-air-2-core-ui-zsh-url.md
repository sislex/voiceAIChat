---
title: core-ui-zsh-url
date: 2026-12-16
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# core-ui-zsh-url

## Что сделано

- Quoted the Core UI package URL in `core_ui`. Checked zsh syntax and verified the version bump from 1.2.39 to 1.2.40 with a stubbed `gh`.

## Что выяснили (факты, которых не было в KB)

- Single quotes prevent zsh from expanding the query delimiter in `?ref=main` as a glob.

## Куда занесено

- docs/kb/features/kb-usage.md — Режим «Оператор»

## Открытые вопросы / что осталось

- None.
