---
title: regression-worktree-retention-kb-gaps
date: 2026-12-03
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# regression-worktree-retention-kb-gaps

## Что сделано

- Сверены и закрыты три обязательных пробела о хранении regression worktree и диагностике owner-гейта.

## Что выяснили (факты, которых не было в KB)

- Kanban удаляет успешные regression worktree, ограниченно хранит failed и восстанавливает cleanup после рестарта.
- Локальный KB CLI устраняет преждевременный обрыв списка тем сменой разделителя строк; footer и строгие отказы сохраняются.

## Куда занесено

- docs/kb/features/releases.md
- docs/kb/kb-workflow.md

## Открытые вопросы / что осталось

- Нет.
