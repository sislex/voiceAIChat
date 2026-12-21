---
title: make-stand-dev-bridge
date: 2026-12-21
machine: 192-168-1-5
author: sislex
---

# make-stand-dev-bridge

## Что сделано

- Сверена цепочка Make RPC → Core → пользовательский стенд и задокументированы операции `sync_dev`, `push` и `merge_dev`.

## Что выяснили (факты, которых не было в KB)

- Make-bridge передаёт `userStand` через dispatcher и `LocalMakeCore` в `UserStands`; Core внедряет общий gate, замок рабочей копии и `GithubService`.
- App-токен слияния ограничен привязанным репозиторием и сохраняет исходные permissions при refresh.

## Куда занесено

- `docs/kb/server-internals.md`

## Открытые вопросы / что осталось

- Нет.
