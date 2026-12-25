---
title: studio-item-editability-contract
date: 2026-12-26
machine: macmini-m5
author: unknown
---

# studio-item-editability-contract

## Что сделано

- Сверены shared-контракты и единое серверное решение editability для карточки, версий, черновиков и операций записи.

## Что выяснили (факты, которых не было в KB)

- `StudioItemVersions` расширяет `StudioItemEditability`, а возвращаемый черновик объединяет этот контракт со `StudioItemDraft`.

## Куда занесено

- docs/kb/shared.md (AI Studio item editability)
- docs/kb/server-internals.md (Studio item catalog permissions)

## Открытые вопросы / что осталось

- Нет.
