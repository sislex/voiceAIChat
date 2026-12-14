---
title: agent-heartbeat-reconnect-kb
date: 2026-12-03
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# agent-heartbeat-reconnect-kb

## Что сделано

Сверены с merge SHA реализация heartbeat агента, обе стороны machines-прокси,
сохранение выполняемых команд в AgentRegistry и связанные тесты. Обновлена
свежесть четырёх затронутых тем и перегенерирован индекс.

## Что выяснили (факты, которых не было в KB)

Транспортный обрыв сохраняет pending `exec` и `execStream` по исходному
`execId` на настраиваемый grace-период. Повторная регистрация того же агента
снимает grace-таймер, но Core не повторяет `exec.start` и не восстанавливает
потерянные кадры. Отмена и исходный guard-timeout продолжают действовать.

## Куда занесено

- docs/kb/machines.md
- docs/kb/server-internals.md
- docs/kb/features/ci-runner.md
- docs/kb/features/feature-preview.md

## Открытые вопросы / что осталось

Нет.
