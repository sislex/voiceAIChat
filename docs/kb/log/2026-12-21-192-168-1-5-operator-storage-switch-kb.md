---
title: operator-storage-switch-kb
date: 2026-12-21
machine: 192-168-1-5
author: sislex
---

# operator-storage-switch-kb

## Что сделано

- Сверены с merge SHA выбор источника образа Storage, откат переключения, расчёт частичной стоимости беседы и изолированные проверки operator helper.
- Обновлена свежесть затронутых тем и перегенерирован индекс.

## Что выяснили (факты, которых не было в KB)

- Активный release override определяется цепочкой Compose работающего контейнера, а не временем изменения файла; без pin сервис Storage управляется через `VC_STORAGE_IMAGE`.
- При `partial` сервер возвращает сумму известных расходов, а восемь проверок переключения выполняются без production Docker.

## Куда занесено

- `docs/kb/features/kb-usage.md`
- `docs/kb/server-internals.md`
- `docs/kb/testing-operations.md`

## Открытые вопросы / что осталось

- Нет.
