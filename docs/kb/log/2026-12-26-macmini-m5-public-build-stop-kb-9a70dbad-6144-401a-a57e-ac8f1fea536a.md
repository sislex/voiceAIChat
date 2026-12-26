---
title: public-build-stop-kb
date: 2026-12-26
machine: macmini-m5
author: unknown
---

# public-build-stop-kb

## Что сделано

- Сверены изменения остановки именованного native public-build и документация Studio demo с текущим merge SHA.
- Обновлены записи проверки тем deploy и testing-operations.

## Что выяснили (факты, которых не было в KB)

- Команда `public-build.mjs stop --instance <name>` находит supervisor по `.public/dev-<name>/dev.pid`; workspace и port offset PID-файл не выбирают.
- Собственный `--state` нужно повторить. Отсутствующий или уже остановленный экземпляр завершает строгую команду `stop` с кодом 1.
- Раздел 23.1 в `docs/studio-demo.md` содержит команду остановки рядом с прямым запуском без провайдера.

## Куда занесено

- `docs/kb/fragments/deploy.md/2026-12-26-358b63d8-bf46-43b4-b724-27c2d8b1fb1e.md`
- `docs/kb/fragments/testing-operations.md/2026-12-26-c2aac4d5-bfd1-48e3-a0b9-f93bb7a90b5e.md`

## Открытые вопросы / что осталось

- Нет.
