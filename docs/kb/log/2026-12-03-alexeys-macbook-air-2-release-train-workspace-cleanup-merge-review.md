---
title: release-train-workspace-cleanup-merge-review
date: 2026-12-03
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# release-train-workspace-cleanup-merge-review

## Что сделано

Сверены обязательные темы с итоговым merge SHA `364513ffa`; их маркеры
свежести обновлены после проверки изменений в package pins, Compose и таймаута
сканирования процессов. Перегенерирован индекс.

## Что выяснили (факты, которых не было в KB)

Новых фактов сверх уже занесённого поведения очистки release train не найдено.
Подтверждено, что успешный поезд удаляет свой workspace после сохранения
`completed`, а failed workspace остаётся для resume и удаляется успешным
запуском только при возрасте журнала более 48 часов и доступной блокировке.

## Куда занесено

- docs/kb/deploy.md#release-train-execution-c01
- docs/kb/testing-operations.md#browser-temporary-paths-and-release-verification

## Открытые вопросы / что осталось

Предсуществующая stale-тема `features/project-knowledge-base.md` оставлена без
изменений согласно условиям merge-рана.
