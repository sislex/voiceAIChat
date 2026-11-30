<!-- Файл генерируется: npm run kb:index. Руками не правь, при конфликте перегенерируй. -->

# База знаний voiceAIChat

Точка входа для агента — корневой [AGENTS.md](../../AGENTS.md).
Правила ведения этой базы — [kb-workflow.md](kb-workflow.md).

## Темы

| Файл | Тема | Сверено | Статус |
|---|---|---|---|
| [admin-app.md](admin-app.md) | Frontend-модуль Administration: граница, store и подключение | 2026-10-07 | ✓ |
| [agent-api-access.md](agent-api-access.md) | External agent access through API tokens | 2026-11-14 | ⚠ 15 коммит(ов) в areas после проверенного SHA: 4f8ef00e5 fix(storage): conversation titles for legacy chat spaces, attachment folders in local date … |
| [architecture.md](architecture.md) | Архитектура: кто с кем разговаривает | 2026-11-19 | ⚠ 31 коммит(ов) в areas после проверенного SHA: 03d47fcaa chore: pin Make 1.8.32 packages (make-ui frontend: stand window in the client browser) … |
| [clients.md](clients.md) | Клиенты и упаковка: web, desktop и agent-tray | 2026-11-14 | ⚠ 14 коммит(ов) в areas после проверенного SHA: 4f8ef00e5 fix(storage): conversation titles for legacy chat spaces, attachment folders in local date … |
| [conventions.md](conventions.md) | Конвенции: код, тесты, гейты, коммиты | 2026-11-14 | ⚠ 24 коммит(ов) в areas после проверенного SHA: 03d47fcaa chore: pin Make 1.8.32 packages (make-ui frontend: stand window in the client browser) … |
| [conversation-groups.md](conversation-groups.md) | Группы и архив бесед | 2026-11-13 | ⚠ 20 коммит(ов) в areas после проверенного SHA: c65d88954 feat(test-plan): browser test plan per library and an admin route … |
| [data-auth.md](data-auth.md) | Данные и доступ: SQLite, пользователи, роли | 2026-11-19 | ⚠ 7 коммит(ов) в areas после проверенного SHA: 4f8ef00e5 fix(storage): conversation titles for legacy chat spaces, attachment folders in local date … |
| [deploy.md](deploy.md) | Деплой: Docker, HTTPS, прод-сервер, env | 2026-11-28 | ✓ |
| [features/ci-runner.md](features/ci-runner.md) | CI-раннер канбана (Авто-подготовка окружения для таска) | 2026-11-14 | ⚠ 33 коммит(ов) в areas после проверенного SHA: 0088e49dd Pin release train 6e5bc18d-9f24-4097-b957-8d65a0265bda … |
| [features/development-preview.md](features/development-preview.md) | Development CI: isolated Docker preview and browser evidence | 2026-11-09 | ✓ |
| [features/feature-preview.md](features/feature-preview.md) | Feature-preview окружения задач | 2026-11-13 | ⚠ 1 коммит(ов) в areas после проверенного SHA: 3ae3d0648 fix(db): retry Postgres schema init on deadlock and skip a needless exclusive DROP INDEX |
| [features/kanban-assistant.md](features/kanban-assistant.md) | Канбан-ассистент: инструменты проекта, управление UI и оркестрация задач | 2026-11-17 | ⚠ 27 коммит(ов) в areas после проверенного SHA: 4f8ef00e5 fix(storage): conversation titles for legacy chat spaces, attachment folders in local date … |
| [features/kb-usage.md](features/kb-usage.md) | Использование базы знаний (телеметрия и панель) | 2026-11-17 | ⚠ 27 коммит(ов) в areas после проверенного SHA: 4f8ef00e5 fix(storage): conversation titles for legacy chat spaces, attachment folders in local date … |
| [features/llm-runners.md](features/llm-runners.md) | Исполнители LLM: контейнеры с claude/codex CLI | 2026-11-17 | ⚠ 16 коммит(ов) в areas после проверенного SHA: 4f8ef00e5 fix(storage): conversation titles for legacy chat spaces, attachment folders in local date … |
| [features/make-browser.md](features/make-browser.md) | Make: браузер ассистента | 2026-11-17 | ⚠ 26 коммит(ов) в areas после проверенного SHA: 4f8ef00e5 fix(storage): conversation titles for legacy chat spaces, attachment folders in local date … |
| [features/manual-qa.md](features/manual-qa.md) | Структурированное ручное QA | 2026-11-14 | ⚠ 16 коммит(ов) в areas после проверенного SHA: 4f8ef00e5 fix(storage): conversation titles for legacy chat spaces, attachment folders in local date … |
| [features/merge-runner.md](features/merge-runner.md) | Merge-ран задачи: безопасное слияние в main | 2026-11-17 | ⚠ 26 коммит(ов) в areas после проверенного SHA: 4f8ef00e5 fix(storage): conversation titles for legacy chat spaces, attachment folders in local date … |
| [features/playwright-reader.md](features/playwright-reader.md) | Playwright Reader и browser-runner | 2026-11-13 | ⚠ 14 коммит(ов) в areas после проверенного SHA: 4fd684f98 fix(public): queue questions while a stopped answer settles, start chats in Chat, hide the internal KB … |
| [features/project-knowledge-base.md](features/project-knowledge-base.md) | База знаний проекта | 2026-11-14 | ⚠ 2 коммит(ов) в areas после проверенного SHA: 3508c4444 fix(knowledge): automatic context injection no longer waits for the LLM reranker … |
| [features/qa-stage-runs.md](features/qa-stage-runs.md) | Раны QA-этапов: отдельные сущности и вкладки карточки | 2026-11-14 | ⚠ 14 коммит(ов) в areas после проверенного SHA: 4f8ef00e5 fix(storage): conversation titles for legacy chat spaces, attachment folders in local date … |
| [features/release-composition.md](features/release-composition.md) | Состав релиза из опубликованных выпусков приложений | 2026-11-02 | ✓ |
| [features/release-gate-plan.md](features/release-gate-plan.md) | Проверки по замене закреплённых архивов | 2026-11-13 | ✓ |
| [features/releases.md](features/releases.md) | Версионные release-ветки и публикация в production | 2026-11-14 | ⚠ 32 коммит(ов) в areas после проверенного SHA: 0088e49dd Pin release train 6e5bc18d-9f24-4097-b957-8d65a0265bda … |
| [features/task-autopilot.md](features/task-autopilot.md) | Автопроход задачи по QA-конвейеру | 2026-11-13 | ⚠ 3 коммит(ов) в areas после проверенного SHA: 3ae3d0648 fix(db): retry Postgres schema init on deadlock and skip a needless exclusive DROP INDEX … |
| [features/task-preparation.md](features/task-preparation.md) | Интерактивная подготовка задачи и Development Brief | 2026-11-14 | ⚠ 15 коммит(ов) в areas после проверенного SHA: 4f8ef00e5 fix(storage): conversation titles for legacy chat spaces, attachment folders in local date … |
| [glossary.md](glossary.md) | Словарь терминов: роли, сервисы, стенды, выпуск, техника | 2026-11-01 | ✓ |
| [image-retouch.md](image-retouch.md) | Локальная AI-ретушь изображений | 2026-11-14 | ⚠ 24 коммит(ов) в areas после проверенного SHA: 4f8ef00e5 fix(storage): conversation titles for legacy chat spaces, attachment folders in local date … |
| [kb-workflow.md](kb-workflow.md) | Как устроена и ведётся база знаний | 2026-11-13 | ✓ |
| [llm.md](llm.md) | LLM: claude/codex CLI, ходы, stream-json, gateway | 2026-11-22 | ⚠ 1 коммит(ов) в areas после проверенного SHA: 4f8ef00e5 fix(storage): conversation titles for legacy chat spaces, attachment folders in local date |
| [machines.md](machines.md) | Машины: компаньон-агент, политика, PTY, проводник | 2026-11-19 | ⚠ 12 коммит(ов) в areas после проверенного SHA: 5d098606f fix(chat): a stopped model API answer unknown to the provider clears its pending cost note … |
| [modules.md](modules.md) | Module ownership map | 2026-11-14 | ✓ |
| [operations-app.md](operations-app.md) | Frontend-модуль Operations: граница, store и подключение | 2026-10-07 | ✓ |
| [projects.md](projects.md) | Проекты и канбан-доска | 2026-11-17 | ⚠ 25 коммит(ов) в areas после проверенного SHA: 5d098606f fix(chat): a stopped model API answer unknown to the provider clears its pending cost note … |
| [protocol.md](protocol.md) | Контракт клиент↔сервер (REST, WS, мосты) | 2026-11-18 | ⚠ 12 коммит(ов) в areas после проверенного SHA: e4ae10f86 fix(test-plan): no test plan route in the minimal build … |
| [server-internals.md](server-internals.md) | server-internals | 2026-11-22 | ⚠ 4 коммит(ов) в areas после проверенного SHA: db2253d2b feat(prod): open the storage blob node on Caddy 8795 for dev stands; fix overlay build context … |
| [shared.md](shared.md) | Общий пакет: типы, контракты и чистая логика | 2026-11-17 | ⚠ 13 коммит(ов) в areas после проверенного SHA: a57d091a4 feat(model-api): a stopped answer gets its actual cost once the run is settled … |
| [stt-runner.md](stt-runner.md) | STT Runner: внутренний протокол, ресурсы и lifecycle | 2026-11-14 | ⚠ 30 коммит(ов) в areas после проверенного SHA: 0088e49dd Pin release train 6e5bc18d-9f24-4097-b957-8d65a0265bda … |
| [stt-tts.md](stt-tts.md) | Речь: Whisper (STT) и Piper/say (TTS) | 2026-11-09 | ✓ |
| [testing-operations.md](testing-operations.md) | Разработка, тестирование, диагностика и эксплуатация | 2026-11-21 | ⚠ 22 коммит(ов) в areas после проверенного SHA: 0088e49dd Pin release train 6e5bc18d-9f24-4097-b957-8d65a0265bda … |
| [tts-runner.md](tts-runner.md) | TTS Runner: ресурсный API, движки и жизненный цикл WAV | 2026-11-14 | ⚠ 30 коммит(ов) в areas после проверенного SHA: 0088e49dd Pin release train 6e5bc18d-9f24-4097-b957-8d65a0265bda … |
| [ui.md](ui.md) | Интерфейс: React, store, remote-мосты и голосовой UX | 2026-11-17 | ⚠ 33 коммит(ов) в areas после проверенного SHA: a9efc02ac chore(contracts): accept the reviewed Identity 1.6.2 baseline for the Shared archive … |
| [usage/chatai-basics.md](usage/chatai-basics.md) | Как пользоваться sislexa | 2026-10-20 | ✓ |
| [usage/user-account.md](usage/user-account.md) | Информация о пользователе | 2026-11-04 | ✓ |

## Инструкции по пакетам

- [apps/automation-runner](../../apps/automation-runner/AGENTS.md)
- [apps/server](../../apps/server/AGENTS.md)
- [packages/component-runtime](../../packages/component-runtime/AGENTS.md)
- [packages/file-storage](../../packages/file-storage/AGENTS.md)
- [packages/kb-tools](../../packages/kb-tools/AGENTS.md)
- [packages/knowledge](../../packages/knowledge/AGENTS.md)
- [packages/shared](../../packages/shared/AGENTS.md)

## Журнал сессий

Всего записей: 1559. Последние:

- [2026-11-28-alexeys-macbook-air-tailae39a6-ts-net-release-train-6e5bc18d-9f24-4097-b957-8d65a0265bda.md](log/2026-11-28-alexeys-macbook-air-tailae39a6-ts-net-release-train-6e5bc18d-9f24-4097-b957-8d65a0265bda.md) — release-train-6e5bc18d-9f24-4097-b957-8d65a0265bda
- [2026-11-28-alexeys-macbook-air-tailae39a6-ts-net-release-train-39ead8f0-85fb-470f-ab02-abc8bce400cc.md](log/2026-11-28-alexeys-macbook-air-tailae39a6-ts-net-release-train-39ead8f0-85fb-470f-ab02-abc8bce400cc.md) — release-train-39ead8f0-85fb-470f-ab02-abc8bce400cc
- [2026-11-26-alexeys-macbook-air-tailae39a6-ts-net-release-train-490da406-8410-4a21-8870-dd5e779a1d1e.md](log/2026-11-26-alexeys-macbook-air-tailae39a6-ts-net-release-train-490da406-8410-4a21-8870-dd5e779a1d1e.md) — release-train-490da406-8410-4a21-8870-dd5e779a1d1e
- [2026-11-26-alexeys-macbook-air-tailae39a6-ts-net-prod-storage-overlay.md](log/2026-11-26-alexeys-macbook-air-tailae39a6-ts-net-prod-storage-overlay.md) — prod-storage-overlay
- [2026-11-26-alexeys-macbook-air-2-release-train-f6beff01-5e02-4525-b260-da89e2b50500.md](log/2026-11-26-alexeys-macbook-air-2-release-train-f6beff01-5e02-4525-b260-da89e2b50500.md) — release-train-f6beff01-5e02-4525-b260-da89e2b50500
- [2026-11-26-alexeys-macbook-air-2-release-train-bd7f5707-527b-41d0-94a0-3dd30c9e65fe.md](log/2026-11-26-alexeys-macbook-air-2-release-train-bd7f5707-527b-41d0-94a0-3dd30c9e65fe.md) — release-train-bd7f5707-527b-41d0-94a0-3dd30c9e65fe
- [2026-11-26-alexeys-macbook-air-2-prod-storage-node-port.md](log/2026-11-26-alexeys-macbook-air-2-prod-storage-node-port.md) — prod-storage-node-port
- [2026-11-26-alexeys-macbook-air-2-prod-storage-image.md](log/2026-11-26-alexeys-macbook-air-2-prod-storage-image.md) — prod-storage-image
- [2026-11-25-alexeys-macbook-air-tailae39a6-ts-net-release-train-afaf1ffa-fe02-49c9-be1e-c7bbc838f08d.md](log/2026-11-25-alexeys-macbook-air-tailae39a6-ts-net-release-train-afaf1ffa-fe02-49c9-be1e-c7bbc838f08d.md) — release-train-afaf1ffa-fe02-49c9-be1e-c7bbc838f08d
- [2026-11-24-alexeys-macbook-air-tailae39a6-ts-net-release-train-c5b1b253-262c-40e1-b9ea-d274fe7a952f.md](log/2026-11-24-alexeys-macbook-air-tailae39a6-ts-net-release-train-c5b1b253-262c-40e1-b9ea-d274fe7a952f.md) — release-train-c5b1b253-262c-40e1-b9ea-d274fe7a952f

## Исторические планы

`docs/plans/` — планы фич с чек-листами. Это намерения, а не состояние кода.
