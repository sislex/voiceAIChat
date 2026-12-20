---
title: web-open-relay
date: 2026-12-20
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# web-open-relay

## Что сделано

- Прокси `/mcp/web` в Core пропускает инструмент `web_open` сервиса Web наравне с `web_fetch`; ожидание ответа сервиса увеличено до 60 с.

## Что выяснили (факты, которых не было в KB)

- SISL-982 писалась до слияния W2 и оставляла в каталоге только `web_fetch`, поэтому `web_open` был недоступен моделям.
- Собственный `web_search` сервиса (W3) ходит в маршрут провайдера Core и с входом по подписке получает 429; рабочий поиск для Gemma — реализация в Core через ход Haiku с `nativeWebSearch`.

## Куда занесено

- docs/kb/llm.md
