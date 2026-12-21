---
title: operator-repo-changes-core-ui
date: 2026-12-21
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# operator-repo-changes-core-ui

## Что сделано

- `repo_changes` оператора сравнивает Core UI по закреплению `@sislexa/core-ui` (строка `core-ui`), а не по устаревшему `@voicechat/chat-app`.
- В инструкции оператора: `core-ui` выпускается `package_release`, в поезд не передаётся.

## Что выяснили (факты, которых не было в KB)

- Закрепление `@voicechat/chat-app` (0.2.0, коммит `29f9fbf`) не двигается выпусками Core UI, а его коммит переписан — GitHub отвечал 404, и оператор не видел невыпущенных правок Core UI.

## Куда занесено

- docs/kb/server-internals.md
