---
title: public-linux-owner
date: 2026-12-30
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# public-linux-owner

## Что сделано

- Публичная сборка на Linux сама отдаёт файлы состояния пользователю служб перед запуском.
- https://sislexa.by запущен на s1.

## Что выяснили (факты, которых не было в KB)

- Docker на Mac не проверяет владельца смонтированных файлов, а Linux проверяет: все службы падали с EACCES.

## Куда занесено

- docs/kb/deploy.md

## Открытые вопросы / что осталось

- Почта и ключ к моделям для sislexa.by.
