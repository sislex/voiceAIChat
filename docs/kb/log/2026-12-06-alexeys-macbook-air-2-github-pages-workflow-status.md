---
title: github-pages-workflow-status
date: 2026-12-06
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# github-pages-workflow-status

## Что сделано

- Статус Pages для сборки через workflow берётся из последнего запуска pages.yml; в токен репозитория добавлено actions: read.

## Что выяснили (факты, которых не было в KB)

- У Pages с build_type workflow поле status = null, а /pages/builds/latest отвечает 404, поэтому Make всегда показывал «Статус сайта неизвестен».

## Куда занесено

- docs/kb/protocol.md

## Открытые вопросы / что осталось

-
