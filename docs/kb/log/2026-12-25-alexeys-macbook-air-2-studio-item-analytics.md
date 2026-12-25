---
title: studio-item-analytics
date: 2026-12-25
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# studio-item-analytics

## Что сделано

- Карточка кубика: `GET /api/studio/items/:id/usage` и `…/results` по конкретной версии с оценкой стабильности (`insufficient_data` при числе прогонов меньше 5).
- Проверка условия кубика `POST …/condition/check`; признаки inherited/dynamic/immutable в каталоге вычисляются по факту.
- Шаблоны этапов как переиспользуемые навыки (`stageTemplate`), фиксация ревизий зависимостей, состав по исторической ревизии.

## Что выяснили (факты, которых не было в KB)

- Результаты без подтверждённой ревизии кубика в статистику версии не входят.

## Куда занесено

- docs/kb/data-auth.md

## Открытые вопросы / что осталось

-
