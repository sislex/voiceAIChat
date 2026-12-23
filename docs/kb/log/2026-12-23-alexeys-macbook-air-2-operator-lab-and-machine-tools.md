---
title: operator-lab-and-machine-tools
date: 2026-12-23
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# operator-lab-and-machine-tools

## Что сделано

- Лаборатория инструкций на сервере: опыты «задания × варианты», параллельность Claude 3 / Codex 3 / Gemma 1, проверки результата, цена, время, вызовы инструментов, журнал прогона, рейтинг вариантов; API `/api/lab/experiments`.
- Инструменты оператора по REST (`/api/projects/:projectId/operator/tools`) с тем же журналом, что у MCP.
- Новые инструменты оператора: `operator_machines`, `operator_machine_select`, `operator_machine_exec`.
- Подтверждения оператора выключены по умолчанию (решение владельца 23.12), включаются `VC_OPERATOR_CONFIRMATIONS=1`.

## Что выяснили (факты, которых не было в KB)

- Ход без сохранённого сообщения пользователя идёт без текста задания: сообщение нужно сохранить и передать его id в `turns.start` (сам ход сохраняет текст только для делегированных клиентов).
- Вызовы инструментов хода лежат в `message_service_data`; строки истории (`listMessages`) их не содержат, читать через `messageServiceData`.
- В минимальной сборке проекты отключены (`application_disabled`), поэтому инструменты оператора на стенде минимальной сборки не проверить; машины подключены только к проду.
- Первый опыт на настоящих моделях (стенд минимальной сборки, режим Chat): haiku ~1 с, gpt-6-luna ~4,7 с, gemma-4-31b ~38 с на задание.

## Куда занесено

- docs/kb/server-internals.md — «Instruction laboratory», «Operator tools over REST and machine tools»
- docs/plans/sislexa-operator-mode.md — план работ

## Открытые вопросы / что осталось

- Экран лаборатории в Core UI (сравнение журналов рядом), сценарии оператора, анализ «чего не хватило слабой модели».
- Доработка инструментов стендов, журнала рана, произвольный SELECT на проде только на чтение.
- Общие моды (ветка `feat/shared-modes`) — последним этапом.
