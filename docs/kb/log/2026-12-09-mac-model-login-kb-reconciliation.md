---
title: model-login-kb-reconciliation
date: 2026-12-09
machine: mac
author: sislex
---

# model-login-kb-reconciliation

## Что сделано

Сверен локальный переключатель Claude Code и Codex с реализацией и тестами; уточнено поведение частичного подключения и выхода.

## Что выяснили (факты, которых не было в KB)

`--only` позволяет оставить второй CLI на подписке, а общий model token сохраняется до отключения последнего управляемого CLI.

## Куда занесено

`docs/kb/llm.md`; после сверки merge SHA также обновлена свежесть `architecture.md` и `testing-operations.md`.

## Открытые вопросы / что осталось

Нет.
