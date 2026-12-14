---
title: browser-window-kb-gaps
date: 2026-12-01
machine: alexeys-macbook-air-tailae39a6-ts-net
author: alexeyrozhnov
---

# browser-window-kb-gaps

## Что сделано

Сверены шесть пробелов KB и восемь обязательных тем с рабочим деревом на merge SHA. Дополнены существующие темы без создания дублирующей статьи.

## Что выяснили (факты, которых не было в KB)

Корневая `.npmrc` задаёт для npm пять повторов загрузки и диапазон задержки 2–30 секунд. Core отправляет поддерживаемому агенту коррелированную команду `browserWindow.ensure`; статусы принимаются только от той же машины и requestId. Автоматический KB-контекст остаётся lexical-only, а model API отключает workspace tools только без transit либо при text-only режиме.

## Куда занесено

- `docs/kb/testing-operations.md`
- `docs/kb/features/make-browser.md`
- Сверены и освежены `llm.md`, `features/project-knowledge-base.md` и восемь обязательных merge-тем.

## Открытые вопросы / что осталось

Нет.
