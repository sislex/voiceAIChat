---
title: pin-identity-1.6.3
date: 2026-12-03
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# pin-identity-1.6.3

## Что сделано

- Закреплена Identity 1.6.3 (API-токен живёт до явного отзыва или истечения срока; «Это не я» отзывает и токены).

## Что выяснили (факты, которых не было в KB)

- Встроенный owner (s3-provider-artifacts) поезд не закрепляет; кроме release-composition apply нужно вручную обновить s3-provider-artifacts.json, a07-composition requiredSources и образ в deploy/public/docker-compose.yml.

## Куда занесено

- docs/kb/deploy.md

## Открытые вопросы / что осталось

- Нет.
