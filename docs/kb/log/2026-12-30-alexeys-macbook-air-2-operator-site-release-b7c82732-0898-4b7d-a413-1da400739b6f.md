---
title: operator-site-release
date: 2026-12-30
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# operator-site-release

## Что сделано

- Оператор выпускает sislexa.by: site_release и site_release_status; сценарий машины сборки — scripts/operator/site-update.py.

## Что выяснили (факты, которых не было в KB)

- Ключ прода к ghcr.io только читает, поэтому образ сайта собирает машина сборки из коммита прода; сайту для скачивания нужен действующий ключ чтения.

## Куда занесено

- журнал и комментарии в коде

## Открытые вопросы / что осталось

- нет
