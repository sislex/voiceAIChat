---
title: claude-prompt-size-mode-recovery
date: 2026-12-26
machine: macmini-m5
author: unknown
---

# claude-prompt-size-mode-recovery

## Что сделано

- Сверены изменения model API, диагностики размера и восстановления разового режима с merge SHA.
- Уточнена граница Core/LLM Runner и обновлены отметки свежести затронутых тем.

## Что выяснили (факты, которых не было в KB)

- В проверенной ревизии внешнего runner аргументы Claude собирает `src/cli/claudeCli.ts`; Core передаёт `prompt` и `systemPrompt` как JSON и CLI-аргументы не строит.
- После ошибки выбранного `/mode` Core останавливает восстановление и сохраняет исходные сегменты, поэтому модель беседы молча не запускается.

## Куда занесено

- `docs/kb/fragments/server-internals.md/`
- `docs/kb/fragments/clients.md/`, `docs/kb/fragments/protocol.md/`, `docs/kb/features/fragments/llm-runners.md/`

## Открытые вопросы / что осталось

- Перенос больших текстов из `argv` в stdin/временные файлы принадлежит внешнему `sislex/llm-runner` и отслеживается в `docs/plans/SISL-1075-llm-runner.md`.
