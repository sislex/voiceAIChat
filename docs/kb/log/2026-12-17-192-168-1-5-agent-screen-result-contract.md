---
title: agent-screen-result-contract
date: 2026-12-17
machine: 192-168-1-5
author: sislex
---

# agent-screen-result-contract

## Что сделано

- Сверен контракт результатов удалённого браузера и ввода с реализацией Core и общими типами.

## Что выяснили (факты, которых не было в KB)

- Agent 0.31 отвечает пустым объектом на browser.navigate/click/type/key/close и `{ done: true }` на screen.input; Core валидирует эти точные формы и нормализует их в `{ ok: true }`.
- AX-дерево сохраняет `truncated`, `nodeId` и `childIds`; узел с идентификатором может не иметь роли, а прежний ролевой формат остаётся допустимым.

## Куда занесено

- `docs/kb/server-internals.md#machine-screen-command-dispatch`

## Открытые вопросы / что осталось

- Нет.
