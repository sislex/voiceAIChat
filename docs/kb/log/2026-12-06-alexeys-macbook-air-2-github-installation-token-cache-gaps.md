---
title: github-installation-token-cache-gaps
date: 2026-12-06
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# github-installation-token-cache-gaps

## Что сделано

Дополнены темы протокола и доступа по результатам сверки GithubService и его тестов.

## Что выяснили (факты, которых не было в KB)

60-секундная lease выдаваемого credential не сокращает срок записи App token в памяти. Повторный REST 401 завершается `github_token_invalid`, а повторная git-ошибка возвращает второй relay result; оба пути ограничены одной попыткой обновления. Конфигурация App фиксируется при создании сервиса, поэтому новый экземпляр начинает с пустым кэшем.

## Куда занесено

- docs/kb/protocol.md#github
- docs/kb/protocol.md#github-access
- docs/kb/data-auth.md#github-access

## Открытые вопросы / что осталось

Нет.
