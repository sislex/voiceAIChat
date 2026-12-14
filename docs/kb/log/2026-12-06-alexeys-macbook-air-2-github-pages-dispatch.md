---
title: github-pages-dispatch
date: 2026-12-06
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# github-pages-dispatch

## Что сделано

- «Опубликовать сейчас» для сайта, собираемого workflow, запускает pages.yml (workflow_dispatch); токен установки с actions: write; App получил Actions read/write.

## Что выяснили (факты, которых не было в KB)

- Повторный PUT источника Pages не запускает деплой; деплой Pages иногда падает «Deployment failed, try again later» — повтор workflow помогает.

## Куда занесено

- docs/kb/protocol.md

## Открытые вопросы / что осталось

-
