---
title: cli-install-archive-verification
date: 2027-01-02
machine: 192-168-1-5
author: sislex
---

# cli-install-archive-verification

## Что сделано

Согласованы инструкции SISL-1152 для Windows, сборки CLI и проверочной установки.

## Что выяснили

Версия осталась 0.1.0. Сборку отличает gitHead 261f529. Запуск без аргументов создаёт чат текущей папки.

## Куда занесено

- machines — сверены scripts/build-cli-download.mjs и оба файла apps/server/cli-download.
- protocol и server-internals — сверены apps/server/src/server.ts и routes/cliInstall.ts.
- testing-operations — сверены проверки архива и CLI_INSTALL_SMOKE в apps/server/src/routes/cliInstall.test.ts.

## Открытые вопросы

По трём пробелам вопросов не осталось.
