---
title: machine-window-runner
date: 2026-11-30
machine: alexeys-macbook-air-tailae39a6-ts-net
author: alexeyrozhnov
---

# machine-window-runner

## Что сделано

- «Открыть в отдельном окне» на проде открывает окно Chrome for Testing на машине пользователя: Core находит её headed browser-runner через агента и передаёт сессию серверному runner'у с `upstream`.

## Что выяснили (факты, которых не было в KB)

- На проде `openStandWindow` запускает сессию на серверном runner'е без экрана; Playwright Reader и Web Reader ходят в тот же runner по sessionId, поэтому маршрутизация сделана в runner'е.

## Куда занесено

- docs/kb/features/make-browser.md#headed-windows-on-the-users-machine

## Открытые вопросы / что осталось

-
