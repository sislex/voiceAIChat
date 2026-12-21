---
title: operator-deploy-confirmation-kb
date: 2026-12-21
machine: 192-168-1-5
author: sislex
---

# operator-deploy-confirmation-kb

## Что сделано

- Сверены и актуализированы сведения о подтверждении `release_deploy` и агрегате стоимости разговоров.

## Что выяснили (факты, которых не было в KB)

- Подтверждение деплоя формируется только после проверки ready-релиза; код связан с ID, версией, SHA и машиной подготовки.
- Для одиночного запроса принимается предложенная фраза с версией, а при конкурирующих запросах требуется точный summary.
- При `partial` поле `costUsd` содержит сумму известных затрат; legacy-кэш без суммы пересчитывается.

## Куда занесено

- `docs/kb/features/kb-usage.md`
- `docs/kb/features/project-knowledge-base.md`
- `docs/kb/server-internals.md`

## Открытые вопросы / что осталось

- Нет.
