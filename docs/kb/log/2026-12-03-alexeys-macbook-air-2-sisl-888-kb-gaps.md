---
title: sisl-888-kb-gaps
date: 2026-12-03
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# sisl-888-kb-gaps

## Что сделано

Закрыты пробелы о shell-транспорте CI, диагностике HTTP 413 и границе standalone-архива оконного раннера. Обязательные темы architecture, deploy, server-internals и testing-operations сверены с merge SHA.

## Что выяснили (факты, которых не было в KB)

Kanban собирает cwd и env в единую shell-команду и передаёт её через внутренний streaming HTTP Core. HTTP 413 возникает до разбора NDJSON и не является результатом команды. Архивный тест Reader сам создаёт агентский layout и `.installed.json`, поэтому не проверяет установщик Agent.

## Куда занесено

- `docs/kb/features/ci-runner.md`
- `docs/kb/features/playwright-reader.md`

## Открытые вопросы / что осталось

Нет. Предсуществующие предупреждения strict-проверки для `conventions.md` и `features/project-knowledge-base.md` не относятся к этому merge.
