---
title: sisl-951-speech-recovery-stability-kb
date: 2026-12-17
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# SISL-951 speech recovery stability KB

## Что сделано

- Сверены тест восстановления речи и runtime-обработка capabilities на merge SHA.
- Обновлена свежесть обеих затронутых тем; индекс перегенерирован.

## Что выяснили (факты, которых не было в KB)

- Девять запусков на m2 в трёх параллельных группах прошли при лимите 5000 мс; сам сценарий занял 24–73 мс.

## Куда занесено

- `docs/kb/testing-operations.md`
- `docs/kb/server-internals.md`

## Открытые вопросы / что осталось

- Нет.
