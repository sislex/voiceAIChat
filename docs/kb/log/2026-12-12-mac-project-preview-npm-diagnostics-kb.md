---
title: project-preview-npm-diagnostics-kb
date: 2026-12-12
machine: mac
author: sislex
---

# project-preview-npm-diagnostics-kb

## Что сделано

Дополнена тема server-internals причиной пустого npm-журнала и текущим поведением preview-установки.

## Что выяснили (факты, которых не было в KB)

Пустой журнал вызывал унаследованный npm_config_loglevel=silent, а не гонка завершения процесса и чтения файла. Preview явно запускает npm с --loglevel=error; gate и machine policy проверяют те же команды. Тест отдельно покрывает задержанную lifecycle-ошибку и раннюю ошибку повреждённого lockfile при silent-конфигурации.

## Куда занесено

- docs/kb/server-internals.md#project-preview-stands

## Открытые вопросы / что осталось

Нет.
