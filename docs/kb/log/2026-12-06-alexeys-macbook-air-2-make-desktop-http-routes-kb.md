---
title: make-desktop-http-routes-kb
date: 2026-12-06
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# make-desktop-http-routes-kb

## Что сделано

- Сверены с merge-кодом ограничения загрузки Make Desktop и композиция HTTP-маршрутов Core.
- Добавлен отсутствовавший обзор HTTP-маршрутов; темы протокола и server internals отмечены свежими.

## Что выяснили (факты, которых не было в KB)

- `buildServer` устанавливает общие HTTP-хуки и auth guard до регистрации доменных роутеров; `index.ts` только запускает собранный Fastify.
- Основной REST набирается из `routes/rest.ts`, а узкие подсистемы подключают собственные роутеры и прокси с локальной авторизацией.

## Куда занесено

- `docs/kb/server-internals.md`
- `docs/kb/protocol.md`

## Открытые вопросы / что осталось

- Нет.
