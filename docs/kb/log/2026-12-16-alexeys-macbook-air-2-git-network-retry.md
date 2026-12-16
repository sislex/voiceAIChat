---
title: git-network-retry
date: 2026-12-16
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# git-network-retry

## Что сделано

- Деплой прода и поезд выпуска повторяют сетевые git-операции при сбое связи с GitHub (до 4 попыток).

## Что выяснили (факты, которых не было в KB)

- 16.12 три обрыва связи с GitHub подряд сорвали выпуск 0.1.688: подготовка, `git pull` деплоя (130 с таймаут) и checkout поезда (promisor remote).

## Куда занесено

- docs/kb/deploy.md

## Открытые вопросы / что осталось

-
