---
title: release-train-docker-config-kb
date: 2026-12-07
machine: mac
author: sislex
---

# release-train-docker-config-kb

## Что сделано

Сверены реализация временного Docker config поезда релиза и её fixture-покрытие на merge SHA. Темы деплоя и эксплуатационного тестирования отмечены проверенными.

## Что выяснили (факты, которых не было в KB)

Поезд ссылается на пользовательские `cli-plugins` и `contexts`, переносит только непустой `currentContext` и не наследует registry credentials или credential helpers. Матрица из 18 fixture-сценариев проверяет оба источника конфигурации, отсутствие опциональных файлов и очистку после успеха и ошибок.

## Куда занесено

- docs/kb/deploy.md
- docs/kb/testing-operations.md

## Открытые вопросы / что осталось

Нет.
