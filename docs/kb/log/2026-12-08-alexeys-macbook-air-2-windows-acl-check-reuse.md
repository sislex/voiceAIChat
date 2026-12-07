---
title: windows-acl-check-reuse
date: 2026-12-08
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# windows-acl-check-reuse

## Что сделано

- Проверка приватности файла токена на Windows переиспользует успешный результат 60 секунд, пока файл не менялся.

## Что выяснили (факты, которых не было в KB)

- На Windows каждое чтение токена компонента синхронно запускало PowerShell; на стенде minimal:dev запросы Core шли по 2–6 секунд, даже /api/health.

## Куда занесено

- docs/kb/data-auth.md

## Открытые вопросы / что осталось

-
