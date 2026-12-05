---
title: make-github-kb-gaps
date: 2026-12-06
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# make-github-kb-gaps

## Что сделано

- Закрыты три пробела KB по GitHub-доступу Make и development gate.

## Что выяснили (факты, которых не было в KB)

- Core связывает GithubService с db.github, валидируемым Make RPC и прямым git.run через MachinesService.
- gate:fast выбирает gate:all для scripts/prod/snapshot-exclude.txt, потому что путь не входит в узкий tooling allowlist и не принадлежит приложению.
- Добавлен точный якорь development-gate-npm-run-gatefast для поиска раздела.

## Куда занесено

- docs/kb/data-auth.md
- docs/kb/testing-operations.md

## Открытые вопросы / что осталось

- Нет.
