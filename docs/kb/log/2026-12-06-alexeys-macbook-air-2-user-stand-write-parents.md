---
title: user-stand-write-parents
date: 2026-12-06
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# user-stand-write-parents

## Что сделано

- Запись файла стенда пользователя создаёт недостающие родительские папки (флаг createParents в check), иначе создание проекта Make из шаблона падало на .github/workflows/pages.yml.

## Что выяснили (факты, которых не было в KB)

- fs.write агента не создаёт родительские папки (ENOENT); Core переводил это в machine_unavailable, Make — в github_unavailable.

## Куда занесено

- docs/kb/server-internals.md

## Открытые вопросы / что осталось

-
