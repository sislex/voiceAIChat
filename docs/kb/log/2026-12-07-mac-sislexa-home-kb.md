---
title: sislexa-home-kb
date: 2026-12-07
machine: mac
author: sislex
---

# sislexa-home-kb

## Что сделано

Сверены с merge SHA выбор каталогов release train, legacy fallback и состав
фикстуры миграции production-тома. Обновлена свежесть затронутых тем и индекс.

## Что выяснили (факты, которых не было в KB)

`sislexaPaths` выбирает `SISLEXA_HOME` или `~/.sislexa`; новые каталоги
worktree и журналов переходят на старые пути независимо и сообщаются одним
предупреждением. Resume проверяет конкретный журнал сначала в новом каталоге,
затем в старом. Фикстура миграции тома копирует `scripts/prod/compose_env.py`,
потому что `deploy.sh` разрешает помощник относительно `VC_REPO_DIR`.

## Куда занесено

Факты находятся в `docs/kb/deploy.md` и `docs/kb/testing-operations.md`.

## Открытые вопросы / что осталось

Нет.
