---
title: minimal-npm12-recovery-kb
date: 2026-12-08
machine: mac
author: sislex
---

# minimal-npm12-recovery-kb

## Что сделано

Сверены установка minimal и recovery-команды с `.npmrc`, `package.json`,
`scripts/minimal.mjs`, `scripts/public-build.mjs` и регрессионными тестами.

## Что выяснили (факты, которых не было в KB)

Core разрешает npm 12 загружать закреплённые remote-архивы, а minimal передаёт
то же разрешение при `npm ci` во всех рабочих копиях. `minimal:stop` и
`minimal:status` не требуют установленных пакетов; dev отказывает до установки,
если супервизор уже жив или один из портов занят.

## Куда занесено

- `docs/kb/deploy.md`

## Открытые вопросы / что осталось

Нет.
