---
title: studio-autonomy-kb
date: 2026-12-26
machine: macmini-m5
author: unknown
---

# studio-autonomy-kb

## Что сделано

- Сверены контракты и серверная реализация автономности Студии на merge SHA.
- Закрыты пробелы о списке операций и актуальной процедуре приёмки native cart.

## Что выяснили (факты, которых не было в KB)

- Отдельного `/api/studio/operations` нет: операции возвращает `GET /api/studio/autonomy`.
- Проверка автономности native cart описана в `docs/acceptance/studio-q3-18-server.md`; повторный add сверяется по квитанции исполнителя без повтора записи.

## Куда занесено

- docs/kb/protocol.md
- docs/kb/server-internals.md
- docs/kb/shared.md (сверена свежесть контракта)

## Открытые вопросы / что осталось

- Нет.
