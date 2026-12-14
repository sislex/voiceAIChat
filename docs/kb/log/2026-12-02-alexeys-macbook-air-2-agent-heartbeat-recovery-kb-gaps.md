---
title: agent-heartbeat-recovery-kb-gaps
date: 2026-12-02
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# agent-heartbeat-recovery-kb-gaps

## Что сделано

- Сверены heartbeat, очистка реестра, обе ноги machines-прокси и поведение опубликованного агента на merge SHA.
- Закрыты три обязательных пробела: причина ложного online, граница восстановления CI/preview и смысл `agent:README.md`.

## Что выяснили (факты, которых не было в KB)

- Раньше Core отправлял ping без дедлайна pong, а локальный ответ прокси мог скрывать недоступность агента.
- Очистка теперь привязана к экземпляру сокета; поздние события старого соединения не затрагивают преемника.
- Транспорт отклоняет незавершённую операцию, но не повторяет CI-команду и не пересоздаёт preview или tunnel.
- `agent:README.md` — идентификатор owner-KB, разрешаемый через регистрацию модуля, а не файл Core или pinned npm-пакета.

## Куда занесено

- `docs/kb/machines.md`
- `docs/kb/features/ci-runner.md`
- `docs/kb/modules.md`

## Открытые вопросы / что осталось

- Нет.
