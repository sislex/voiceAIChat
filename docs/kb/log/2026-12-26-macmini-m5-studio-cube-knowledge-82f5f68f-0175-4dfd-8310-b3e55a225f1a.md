---
title: studio-cube-knowledge
date: 2026-12-26
machine: macmini-m5
author: unknown
---

# studio-cube-knowledge

## Что сделано

- Сверены cube moderation, pilot execution, knowledge-demo fixtures и библиотечная переиндексация на merge SHA.
- Добавлены поисковые адреса для Studio demo, skill publication, cube execution и pilot requests.

## Что выяснили (факты, которых не было в KB)

- Три разных операции используют три разные версии: приватного навыка, checking-заявки и cube report.
- Незавершённая индексация переживает повторный вход только внутри того же процесса Core и изолирована по пользователю и tenant.

## Куда занесено

- docs/kb/fragments/deploy.md
- docs/kb/fragments/protocol.md
- docs/kb/fragments/server-internals.md
- docs/kb/fragments/ui.md

## Открытые вопросы / что осталось

- Нет.
