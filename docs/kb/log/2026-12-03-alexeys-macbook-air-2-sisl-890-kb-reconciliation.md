---
title: sisl-890-kb-reconciliation
date: 2026-12-03
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# sisl-890-kb-reconciliation

## Что сделано

- Сверены с merge SHA шесть обязательных пробелов SISL-890 и актуализирована свежесть затронутых тем.
- Добавлены отсутствовавшие сведения о platform pin, исторической семантике KB CLI и границе регистрации модулей проекта.

## Что выяснили (факты, которых не было в KB)

- `tsx` 4.23.0 использует вложенный `esbuild` 0.28.1 и Darwin ARM64 binary той же версии.
- KB CLI 0.1.0 учитывал совместный коммит кода и темы; 0.1.1 исключает коммиты самой темы.
- Core выполняет fetch после `kb.ensureModule`; возвращённый модуль может ещё иметь статус `indexing`.

## Куда занесено

- `docs/kb/testing-operations.md`
- `docs/kb/kb-workflow.md`
- `docs/kb/features/project-knowledge-base.md`
- Повторно сверены `conventions.md`, `server-internals.md` и `features/releases.md`.

## Открытые вопросы / что осталось

- Специфическая реализация принимающего probe в Kanban находится в owner-репозитории и этим Core checkout не подтверждается; в Core KB зафиксирована только проверяемая RPC/fetch-граница.
