---
title: github-sislexa-verify
date: 2026-12-06
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# github-sislexa-verify

## Что сделано

- В режиме sislexa проверка доступа к GitHub получает токен установки App, а GET доступа показывает организацию App; раньше в Make было «Недействительный токен GitHub».

## Что выяснили (факты, которых не было в KB)

- verify проверял только пользовательский токен, поэтому в режиме sislexa всегда отвечал github_token_invalid.

## Куда занесено

- docs/kb/protocol.md

## Открытые вопросы / что осталось

-
