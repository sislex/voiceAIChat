---
title: studio-skill-sharing-installation-kb
date: 2026-12-26
machine: macmini-m5
author: unknown
---

# studio-skill-sharing-installation-kb

## Что сделано

- Сверены режимы обмена навыками, status API, изоляция областей и каталог environment settings на merge SHA.
- Обновлены записи свежести затронутых тем и локальный индекс.

## Что выяснили (факты, которых не было в KB)

- Режим installation использует общую область с пустым tenant, не меняя tenant личного черновика.
- Status API позволяет интерфейсу отличить выключенную установку от запрета по tenant без запроса закрытой очереди.

## Куда занесено

- docs/kb/fragments/deploy.md
- docs/kb/fragments/server-internals.md
- docs/kb/fragments/protocol.md
- docs/kb/fragments/shared.md

## Открытые вопросы / что осталось

- Core UI должен использовать status API для состояния «обмен навыками выключен настройкой установки».
