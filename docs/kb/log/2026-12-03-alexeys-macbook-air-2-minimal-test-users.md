---
title: minimal-test-users
date: 2026-12-03
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# minimal-test-users

## Что сделано

- Минимальный стенд при каждом запуске заводит admin/123 и user/123 в своей базе (код хранилища Identity, личные пространства как при регистрации).

## Что выяснили (факты, которых не было в KB)

- Регистрация в Identity требует приглашение и проверяет политику паролей, поэтому пароль 123 ставится напрямую через store (setUserPassword).

## Куда занесено

- docs/kb/deploy.md, deploy/public/README.md

## Открытые вопросы / что осталось

- Нет.
