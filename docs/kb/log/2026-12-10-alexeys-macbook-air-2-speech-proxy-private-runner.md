---
title: speech-proxy-private-runner
date: 2026-12-10
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# speech-proxy-private-runner

## Что сделано

- Прокси речи принимает настроенный адрес раннера по http и https без правила «только loopback».

## Что выяснили (факты, которых не было в KB)

- На проде раннеры речи доступны по обычному HTTP в закрытой сети (адрес Tailscale); проверка «HTTPS или loopback» давала `runner_unavailable` и скрывала `speechProxy` в 0.1.649.

## Куда занесено

- docs/kb/stt-tts.md

## Открытые вопросы / что осталось

-
