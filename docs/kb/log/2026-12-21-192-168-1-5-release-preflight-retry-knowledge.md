---
title: release-preflight-retry-knowledge
date: 2026-12-21
machine: 192-168-1-5
author: sislex
---

# release-preflight-retry-knowledge

## Что сделано

- Сверены с merge SHA ограниченные повторы Release Center preflight и офлайн-проверки восстановления.
- Обновлена свежесть тем deploy и testing-operations.

## Что выяснили (факты, которых не было в KB)

- Временные ошибки GET preflight и списка веток повторяются до трёх раз; явный отказ не повторяется.
- После исчерпания попыток журнал сохраняет preflight как pending, а resume не повторяет завершённую публикацию.

## Куда занесено

- [Release train execution](../deploy.md#release-train-execution-c01)
- [Разработка, тестирование, диагностика и эксплуатация](../testing-operations.md)

## Открытые вопросы / что осталось

- Нет.
