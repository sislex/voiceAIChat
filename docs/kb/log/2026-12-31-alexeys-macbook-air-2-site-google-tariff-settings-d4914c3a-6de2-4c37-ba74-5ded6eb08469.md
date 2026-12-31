---
title: site-google-tariff-settings
date: 2026-12-31
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# site-google-tariff-settings

## Что сделано

- В установку публичного сайта и общего Identity добавлены выключенные по умолчанию настройки тарифов и входа через Google.
- Пустая `SISLEXA_SITE_RULES` из Compose больше не роняет Core при включённых тарифах.

## Что выяснили (факты, которых не было в KB)

- Мост Core ↔ Identity (`packages/client/src/server.ts` в Identity) не передавал заголовок `Location`; без этого вход через Google на сайте не работает. Исправлено в Identity, Core нужен пакет с исправлением.

## Куда занесено

- docs/kb/fragments/deploy.md

## Открытые вопросы / что осталось

- Выпустить Identity и закрепить её пакет в Core, затем задать клиента Google.
