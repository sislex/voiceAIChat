---
title: tooling-parallel-merge-verification
date: 2026-12-09
machine: mac
author: sislex
---

# tooling-parallel-merge-verification

## Что сделано

- Сверены обязательные темы architecture, conventions и testing-operations с merge SHA ddc65cf25.
- Подтверждены реализация параллельного tooling-раннера, изоляция частей и агрегирование диагностики.

## Что выяснили (факты, которых не было в KB)

- Оба пробела уже закрыты в testing-operations: там зафиксированы схема пулов и шардов, передача --extra, приватные HOME/отчёты и исходный профиль самых долгих файлов.
- Последующие изменения extra-tests сохраняют описанную границу: on-demand extra-группа не входит в full gate.

## Куда занесено

- docs/kb/testing-operations.md
- Метаданные сверки обновлены также в docs/kb/architecture.md и docs/kb/conventions.md.

## Открытые вопросы / что осталось

- Нет.
