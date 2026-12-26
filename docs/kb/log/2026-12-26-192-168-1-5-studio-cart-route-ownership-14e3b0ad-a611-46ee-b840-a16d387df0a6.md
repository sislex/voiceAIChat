---
title: studio-cart-route-ownership
date: 2026-12-26
machine: 192-168-1-5
author: sislex
---

# studio-cart-route-ownership

## Что сделано

- Дополнено описание распределения серверных маршрутов корзины Studio.
- Сверены обязательные темы architecture и conventions с изменением pin Core UI.

## Что выяснили (факты, которых не было в KB)

- Публичный путь корзины — `/api/studio/stages/add-to-cart`; маршрута `/api/studio/cart` нет.
- Композиционная функция называется `registerStudioCart`; символа `registerStudioCartRoutes` нет.
- Поиск, первая корзина, автономность и релизы разделены по модулям, но регистрируются общей точкой.

## Куда занесено

- docs/kb/fragments/server-internals.md/2026-12-26-0300affb-48df-4ce3-9873-970427237dee.md

## Открытые вопросы / что осталось

- Нет.
