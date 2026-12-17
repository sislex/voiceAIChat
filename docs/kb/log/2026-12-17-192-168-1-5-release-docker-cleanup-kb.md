---
title: release-docker-cleanup-kb
date: 2026-12-17
machine: 192-168-1-5
author: sislex
---

# release-docker-cleanup-kb

## Что сделано

- Сверены и дополнены темы выпуска, режима «Оператор» и эксплуатационных тестов после добавления автоматической очистки локального Docker-хранилища.

## Что выяснили (факты, которых не было в KB)

- Успешные push регистрируются до публикации GitHub release, а общий замок охватывает параллельных владельцев и отдельную storage-сборку до конца очистки.
- Launcher читает версию Core UI через `gh api` с одинарными кавычками вокруг URL, чтобы zsh не интерпретировал `?` как glob.

## Куда занесено

- `docs/kb/deploy.md`
- `docs/kb/features/kb-usage.md`
- `docs/kb/features/release-composition.md`
- `docs/kb/testing-operations.md`

## Открытые вопросы / что осталось

- Нет.
