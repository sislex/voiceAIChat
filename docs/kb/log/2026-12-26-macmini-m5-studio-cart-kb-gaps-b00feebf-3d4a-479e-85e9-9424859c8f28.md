---
title: studio-cart-kb-gaps
date: 2026-12-26
machine: macmini-m5
author: unknown
---

# studio-cart-kb-gaps

## Что сделано

- Сверены контракты studioCart, native demo shop, сохранённый chat handoff и studio-demo seed с рабочей копией.
- Дополнен существующий раздел server-internals без создания второй темы.

## Что выяснили (факты, которых не было в KB)

- studioCart внедряется через BuildOptions, а native demo provider включается отдельным Core-only аргументом и остаётся недоступным в production и контейнере.
- studio-demo идемпотентно создаёт [Demo] Cart, но само по себе не включает магазин.
- Подтверждение сохранённого хода принимает только точную неусечённую команду для book/pen и использует turn ID как operationId.

## Куда занесено

- docs/kb/fragments/server-internals.md/2026-12-26-5749b2c4-1f94-4a0c-ac49-f1d84379be05.md

## Открытые вопросы / что осталось

- Нет.
