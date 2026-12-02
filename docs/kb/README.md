<!-- Файл генерируется: npm run kb:index. Руками не правь, при конфликте перегенерируй. -->

# База знаний voiceAIChat

Точка входа для агента — корневой [AGENTS.md](../../AGENTS.md).
Правила ведения этой базы — [kb-workflow.md](kb-workflow.md).

## Темы

| Файл | Тема | Сверено | Статус |
|---|---|---|---|
| [admin-app.md](admin-app.md) | Frontend-модуль Administration: граница, store и подключение | 2026-10-07 | ✓ |
| [agent-api-access.md](agent-api-access.md) | External agent access through API tokens | 2026-12-01 | ✓ |
| [architecture.md](architecture.md) | Архитектура: кто с кем разговаривает | 2026-12-01 | ⚠ 8 коммит(ов) в areas после проверенного SHA: c069fc0cd chore: repin agent 0.26.2 archive with the built bundle … |
| [clients.md](clients.md) | Клиенты и упаковка: web, desktop и agent-tray | 2026-12-01 | ✓ |
| [conventions.md](conventions.md) | Конвенции: код, тесты, гейты, коммиты | 2026-12-01 | ⚠ 6 коммит(ов) в areas после проверенного SHA: c069fc0cd chore: repin agent 0.26.2 archive with the built bundle … |
| [conversation-groups.md](conversation-groups.md) | Группы и архив бесед | 2026-12-01 | ✓ |
| [data-auth.md](data-auth.md) | Данные и доступ: SQLite, пользователи, роли | 2026-12-01 | ✓ |
| [deploy.md](deploy.md) | Деплой: Docker, HTTPS, прод-сервер, env | 2026-12-03 | ✓ |
| [features/ci-runner.md](features/ci-runner.md) | CI-раннер канбана (Авто-подготовка окружения для таска) | 2026-12-03 | ⚠ 1 коммит(ов) в areas после проверенного SHA: ab910ddad Pin release train 65f46bf0-8584-4e19-90fa-b06cd08838f1 |
| [features/development-preview.md](features/development-preview.md) | Development CI: isolated Docker preview and browser evidence | 2026-11-09 | ✓ |
| [features/feature-preview.md](features/feature-preview.md) | Feature-preview окружения задач | 2026-12-03 | ✓ |
| [features/kanban-assistant.md](features/kanban-assistant.md) | Канбан-ассистент: инструменты проекта, управление UI и оркестрация задач | 2026-12-01 | ✓ |
| [features/kb-usage.md](features/kb-usage.md) | Использование базы знаний (телеметрия и панель) | 2026-12-01 | ✓ |
| [features/llm-runners.md](features/llm-runners.md) | Исполнители LLM: контейнеры с claude/codex CLI | 2026-12-01 | ✓ |
| [features/make-browser.md](features/make-browser.md) | Make: браузер ассистента | 2026-12-01 | ✓ |
| [features/manual-qa.md](features/manual-qa.md) | Структурированное ручное QA | 2026-12-01 | ✓ |
| [features/merge-runner.md](features/merge-runner.md) | Merge-ран задачи: безопасное слияние в main | 2026-12-01 | ✓ |
| [features/playwright-reader.md](features/playwright-reader.md) | Playwright Reader и browser-runner | 2026-12-01 | ✓ |
| [features/project-knowledge-base.md](features/project-knowledge-base.md) | База знаний проекта | 2026-12-01 | ⚠ 1 коммит(ов) в areas после проверенного SHA: aa6ddcaf5 docs(kb): update after merge 9d829199-3162-48df-a917-c311d9d50d8a |
| [features/qa-stage-runs.md](features/qa-stage-runs.md) | Раны QA-этапов: отдельные сущности и вкладки карточки | 2026-12-01 | ✓ |
| [features/release-composition.md](features/release-composition.md) | Состав релиза из опубликованных выпусков приложений | 2026-11-02 | ✓ |
| [features/release-gate-plan.md](features/release-gate-plan.md) | Проверки по замене закреплённых архивов | 2026-11-13 | ✓ |
| [features/releases.md](features/releases.md) | Версионные release-ветки и публикация в production | 2026-12-01 | ⚠ 9 коммит(ов) в areas после проверенного SHA: ab910ddad Pin release train 65f46bf0-8584-4e19-90fa-b06cd08838f1 … |
| [features/task-autopilot.md](features/task-autopilot.md) | Автопроход задачи по QA-конвейеру | 2026-12-01 | ✓ |
| [features/task-preparation.md](features/task-preparation.md) | Интерактивная подготовка задачи и Development Brief | 2026-12-01 | ✓ |
| [glossary.md](glossary.md) | Словарь терминов: роли, сервисы, стенды, выпуск, техника | 2026-11-01 | ✓ |
| [image-retouch.md](image-retouch.md) | Локальная AI-ретушь изображений | 2026-12-01 | ✓ |
| [kb-workflow.md](kb-workflow.md) | Как устроена и ведётся база знаний | 2026-11-13 | ✓ |
| [llm.md](llm.md) | LLM: claude/codex CLI, ходы, stream-json, gateway | 2026-12-01 | ✓ |
| [machines.md](machines.md) | Машины: компаньон-агент, политика, PTY, проводник | 2026-12-03 | ✓ |
| [modules.md](modules.md) | Module ownership map | 2026-12-02 | ✓ |
| [operations-app.md](operations-app.md) | Frontend-модуль Operations: граница, store и подключение | 2026-10-07 | ✓ |
| [projects.md](projects.md) | Проекты и канбан-доска | 2026-12-01 | ✓ |
| [protocol.md](protocol.md) | Контракт клиент↔сервер (REST, WS, мосты) | 2026-12-01 | ✓ |
| [server-internals.md](server-internals.md) | server-internals | 2026-12-03 | ✓ |
| [shared.md](shared.md) | Общий пакет: типы, контракты и чистая логика | 2026-12-01 | ✓ |
| [stt-runner.md](stt-runner.md) | STT Runner: внутренний протокол, ресурсы и lifecycle | 2026-12-01 | ⚠ 9 коммит(ов) в areas после проверенного SHA: ab910ddad Pin release train 65f46bf0-8584-4e19-90fa-b06cd08838f1 … |
| [stt-tts.md](stt-tts.md) | Речь: Whisper (STT) и Piper/say (TTS) | 2026-11-09 | ✓ |
| [testing-operations.md](testing-operations.md) | Разработка, тестирование, диагностика и эксплуатация | 2026-12-01 | ⚠ 11 коммит(ов) в areas после проверенного SHA: ab910ddad Pin release train 65f46bf0-8584-4e19-90fa-b06cd08838f1 … |
| [tts-runner.md](tts-runner.md) | TTS Runner: ресурсный API, движки и жизненный цикл WAV | 2026-12-01 | ⚠ 9 коммит(ов) в areas после проверенного SHA: ab910ddad Pin release train 65f46bf0-8584-4e19-90fa-b06cd08838f1 … |
| [ui.md](ui.md) | Интерфейс: React, store, remote-мосты и голосовой UX | 2026-12-01 | ✓ |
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

Всего записей: 1584. Последние:

- [2026-12-03-alexeys-macbook-air-2-release-train-65f46bf0-8584-4e19-90fa-b06cd08838f1.md](log/2026-12-03-alexeys-macbook-air-2-release-train-65f46bf0-8584-4e19-90fa-b06cd08838f1.md) — release-train-65f46bf0-8584-4e19-90fa-b06cd08838f1
- [2026-12-03-alexeys-macbook-air-2-agent-heartbeat-reconnect-kb.md](log/2026-12-03-alexeys-macbook-air-2-agent-heartbeat-reconnect-kb.md) — agent-heartbeat-reconnect-kb
- [2026-12-02-alexeys-macbook-air-tailae39a6-ts-net-window-preparation-retry.md](log/2026-12-02-alexeys-macbook-air-tailae39a6-ts-net-window-preparation-retry.md) — window-preparation-retry
- [2026-12-02-alexeys-macbook-air-tailae39a6-ts-net-window-preparation-retry-reconciliation.md](log/2026-12-02-alexeys-macbook-air-tailae39a6-ts-net-window-preparation-retry-reconciliation.md) — window-preparation-retry-reconciliation
- [2026-12-02-alexeys-macbook-air-tailae39a6-ts-net-release-train-594944b4-f1b0-4714-b6c7-6a2de51fc860.md](log/2026-12-02-alexeys-macbook-air-tailae39a6-ts-net-release-train-594944b4-f1b0-4714-b6c7-6a2de51fc860.md) — release-train-594944b4-f1b0-4714-b6c7-6a2de51fc860
- [2026-12-02-alexeys-macbook-air-tailae39a6-ts-net-release-train-53f7fb21-84c5-4d6b-9c08-a4ae4b1b4bb2.md](log/2026-12-02-alexeys-macbook-air-tailae39a6-ts-net-release-train-53f7fb21-84c5-4d6b-9c08-a4ae4b1b4bb2.md) — release-train-53f7fb21-84c5-4d6b-9c08-a4ae4b1b4bb2
- [2026-12-02-alexeys-macbook-air-2-release-train-8996345c-2dbe-462e-abc3-691aaf9d4ad1.md](log/2026-12-02-alexeys-macbook-air-2-release-train-8996345c-2dbe-462e-abc3-691aaf9d4ad1.md) — release-train-8996345c-2dbe-462e-abc3-691aaf9d4ad1
- [2026-12-02-alexeys-macbook-air-2-release-train-5a798b73-766c-4fb1-a64b-bb0419182977.md](log/2026-12-02-alexeys-macbook-air-2-release-train-5a798b73-766c-4fb1-a64b-bb0419182977.md) — release-train-5a798b73-766c-4fb1-a64b-bb0419182977
- [2026-12-02-alexeys-macbook-air-2-release-train-2f118884-8ce3-4635-9283-487513bf9d38.md](log/2026-12-02-alexeys-macbook-air-2-release-train-2f118884-8ce3-4635-9283-487513bf9d38.md) — release-train-2f118884-8ce3-4635-9283-487513bf9d38
- [2026-12-02-alexeys-macbook-air-2-release-train-0bdfc945-df3d-4f36-8283-aa67035a9311.md](log/2026-12-02-alexeys-macbook-air-2-release-train-0bdfc945-df3d-4f36-8283-aa67035a9311.md) — release-train-0bdfc945-df3d-4f36-8283-aa67035a9311

## Исторические планы

`docs/plans/` — планы фич с чек-листами. Это намерения, а не состояние кода.
