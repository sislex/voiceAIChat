---
title: window-runner-1-2-6
date: 2026-12-04
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# window-runner-1-2-6

## Что сделано

- Выпущен browser-runner 1.2.6 (playwrightreader #45, архив в sislex/browser-runner-releases), в `.env` прода дописаны `VC_BROWSER_WINDOW_RUNNER_VERSION=1.2.6` и URL архива, контейнер Core пересоздан.
- Проверено в браузере: Make на тонком клиенте 5280, беседа «sislexa min» — «Открыть в отдельном окне» открывает Chrome for Testing на m2 с http://127.0.0.1:29273/.

## Что выяснили (факты, которых не было в KB)

- Раннер 1.2.5 писал дескриптор `{port, token, pid}`; Core с e12a4c121 требует `version` и `installationPath`, поэтому старт окна уходил в серверный раннер и отвечал `503 browser_windows_disabled`.

## Куда занесено

- docs/kb/deploy.md

## Открытые вопросы / что осталось

- Нет.
