<!-- Файл генерируется: npm run kb:index. Руками не правь, при конфликте перегенерируй. -->

# База знаний voiceAIChat

Точка входа для агента — корневой [AGENTS.md](../../AGENTS.md).
Правила ведения этой базы — [kb-workflow.md](kb-workflow.md).

## Темы

| Файл | Тема | Сверено | Статус |
|---|---|---|---|
| [admin-app.md](admin-app.md) | Frontend-модуль Administration: граница, store и подключение | 2026-10-07 | ✓ |
| [agent-api-access.md](agent-api-access.md) | External agent access through API tokens | 2026-12-06 | ✓ |
| [architecture.md](architecture.md) | Архитектура: кто с кем разговаривает | 2026-12-06 | ⚠ 2 коммит(ов) в areas после проверенного SHA: a60163861 chore: pin Make 1.8.38 packages (narrow-screen layout and stand header fixes) … |
| [clients.md](clients.md) | Клиенты и упаковка: web, desktop и agent-tray | 2026-12-06 | ✓ |
| [conventions.md](conventions.md) | Конвенции: код, тесты, гейты, коммиты | 2026-12-06 | ⚠ 2 коммит(ов) в areas после проверенного SHA: a60163861 chore: pin Make 1.8.38 packages (narrow-screen layout and stand header fixes) … |
| [conversation-groups.md](conversation-groups.md) | Группы и архив бесед | 2026-12-06 | ✓ |
| [data-auth.md](data-auth.md) | Данные и доступ: SQLite, пользователи, роли | 2026-12-06 | ✓ |
| [deploy.md](deploy.md) | Деплой: Docker, HTTPS, прод-сервер, env | 2026-12-06 | ✓ |
| [features/ci-runner.md](features/ci-runner.md) | CI-раннер канбана (Авто-подготовка окружения для таска) | 2026-12-06 | ⚠ 2 коммит(ов) в areas после проверенного SHA: 56aeaaf59 Pin release train bd962cd6-5348-4c35-893b-000a21721622 … |
| [features/development-preview.md](features/development-preview.md) | Development CI: isolated Docker preview and browser evidence | 2026-11-09 | ✓ |
| [features/feature-preview.md](features/feature-preview.md) | Feature-preview окружения задач | 2026-12-06 | ✓ |
| [features/kanban-assistant.md](features/kanban-assistant.md) | Канбан-ассистент: инструменты проекта, управление UI и оркестрация задач | 2026-12-06 | ✓ |
| [features/kb-usage.md](features/kb-usage.md) | Использование базы знаний (телеметрия и панель) | 2026-12-06 | ✓ |
| [features/llm-runners.md](features/llm-runners.md) | Исполнители LLM: контейнеры с claude/codex CLI | 2026-12-06 | ✓ |
| [features/make-browser.md](features/make-browser.md) | Make: браузер ассистента | 2026-12-06 | ✓ |
| [features/manual-qa.md](features/manual-qa.md) | Структурированное ручное QA | 2026-12-06 | ✓ |
| [features/merge-runner.md](features/merge-runner.md) | Merge-ран задачи: безопасное слияние в main | 2026-12-06 | ✓ |
| [features/playwright-reader.md](features/playwright-reader.md) | Playwright Reader и browser-runner | 2026-12-06 | ✓ |
| [features/project-knowledge-base.md](features/project-knowledge-base.md) | База знаний проекта | 2026-12-03 | ✓ |
| [features/qa-stage-runs.md](features/qa-stage-runs.md) | Раны QA-этапов: отдельные сущности и вкладки карточки | 2026-12-06 | ✓ |
| [features/release-composition.md](features/release-composition.md) | Состав релиза из опубликованных выпусков приложений | 2026-11-02 | ✓ |
| [features/release-gate-plan.md](features/release-gate-plan.md) | Проверки по замене закреплённых архивов | 2026-11-13 | ✓ |
| [features/releases.md](features/releases.md) | Версионные release-ветки и публикация в production | 2026-12-06 | ⚠ 1 коммит(ов) в areas после проверенного SHA: 56aeaaf59 Pin release train bd962cd6-5348-4c35-893b-000a21721622 |
| [features/task-autopilot.md](features/task-autopilot.md) | Автопроход задачи по QA-конвейеру | 2026-12-06 | ✓ |
| [features/task-preparation.md](features/task-preparation.md) | Интерактивная подготовка задачи и Development Brief | 2026-12-06 | ✓ |
| [glossary.md](glossary.md) | Словарь терминов: роли, сервисы, стенды, выпуск, техника | 2026-11-01 | ✓ |
| [image-retouch.md](image-retouch.md) | Локальная AI-ретушь изображений | 2026-12-06 | ✓ |
| [kb-workflow.md](kb-workflow.md) | Как устроена и ведётся база знаний | 2026-12-03 | ✓ |
| [llm.md](llm.md) | LLM: claude/codex CLI, ходы, stream-json, gateway | 2026-12-06 | ✓ |
| [machines.md](machines.md) | Машины: компаньон-агент, политика, PTY, проводник | 2026-12-06 | ✓ |
| [modules.md](modules.md) | Module ownership map | 2026-12-02 | ✓ |
| [operations-app.md](operations-app.md) | Frontend-модуль Operations: граница, store и подключение | 2026-10-07 | ✓ |
| [projects.md](projects.md) | Проекты и канбан-доска | 2026-12-06 | ✓ |
| [protocol.md](protocol.md) | Контракт клиент↔сервер (REST, WS, мосты) | 2026-12-06 | ✓ |
| [server-internals.md](server-internals.md) | server-internals | 2026-12-06 | ✓ |
| [shared.md](shared.md) | Общий пакет: типы, контракты и чистая логика | 2026-12-06 | ✓ |
| [stt-runner.md](stt-runner.md) | STT Runner: внутренний протокол, ресурсы и lifecycle | 2026-12-06 | ⚠ 2 коммит(ов) в areas после проверенного SHA: 56aeaaf59 Pin release train bd962cd6-5348-4c35-893b-000a21721622 … |
| [stt-tts.md](stt-tts.md) | Речь: Whisper (STT) и Piper/say (TTS) | 2026-11-09 | ✓ |
| [testing-operations.md](testing-operations.md) | Разработка, тестирование, диагностика и эксплуатация | 2026-12-06 | ⚠ 2 коммит(ов) в areas после проверенного SHA: a60163861 chore: pin Make 1.8.38 packages (narrow-screen layout and stand header fixes) … |
| [tts-runner.md](tts-runner.md) | TTS Runner: ресурсный API, движки и жизненный цикл WAV | 2026-12-06 | ⚠ 2 коммит(ов) в areas после проверенного SHA: 56aeaaf59 Pin release train bd962cd6-5348-4c35-893b-000a21721622 … |
| [ui.md](ui.md) | Интерфейс: React, store, remote-мосты и голосовой UX | 2026-12-06 | ✓ |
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

Всего записей: 1652. Последние:

- [2026-12-06-alexeys-macbook-air-2-user-stand-write-parents.md](log/2026-12-06-alexeys-macbook-air-2-user-stand-write-parents.md) — user-stand-write-parents
- [2026-12-06-alexeys-macbook-air-2-sisl-903-compose-secret-environment.md](log/2026-12-06-alexeys-macbook-air-2-sisl-903-compose-secret-environment.md) — sisl-903-compose-secret-environment
- [2026-12-06-alexeys-macbook-air-2-release-train-no-tests.md](log/2026-12-06-alexeys-macbook-air-2-release-train-no-tests.md) — release-train-no-tests
- [2026-12-06-alexeys-macbook-air-2-release-train-e333e68b-60c0-4eef-800a-10d7af1a0497.md](log/2026-12-06-alexeys-macbook-air-2-release-train-e333e68b-60c0-4eef-800a-10d7af1a0497.md) — release-train-e333e68b-60c0-4eef-800a-10d7af1a0497
- [2026-12-06-alexeys-macbook-air-2-release-train-bd962cd6-5348-4c35-893b-000a21721622.md](log/2026-12-06-alexeys-macbook-air-2-release-train-bd962cd6-5348-4c35-893b-000a21721622.md) — release-train-bd962cd6-5348-4c35-893b-000a21721622
- [2026-12-06-alexeys-macbook-air-2-release-train-59f80e94-2cc7-4b37-ac86-e9da19c55cfc.md](log/2026-12-06-alexeys-macbook-air-2-release-train-59f80e94-2cc7-4b37-ac86-e9da19c55cfc.md) — release-train-59f80e94-2cc7-4b37-ac86-e9da19c55cfc
- [2026-12-06-alexeys-macbook-air-2-release-train-42c25135-9230-4b2c-99c8-f841581bdac8.md](log/2026-12-06-alexeys-macbook-air-2-release-train-42c25135-9230-4b2c-99c8-f841581bdac8.md) — release-train-42c25135-9230-4b2c-99c8-f841581bdac8
- [2026-12-06-alexeys-macbook-air-2-release-train-2b16395c-87f0-4e24-8e20-70b63984b677.md](log/2026-12-06-alexeys-macbook-air-2-release-train-2b16395c-87f0-4e24-8e20-70b63984b677.md) — release-train-2b16395c-87f0-4e24-8e20-70b63984b677
- [2026-12-06-alexeys-macbook-air-2-release-train-28d75f09-a5f8-4af9-a482-a6cbe9436da3.md](log/2026-12-06-alexeys-macbook-air-2-release-train-28d75f09-a5f8-4af9-a482-a6cbe9436da3.md) — release-train-28d75f09-a5f8-4af9-a482-a6cbe9436da3
- [2026-12-06-alexeys-macbook-air-2-release-train-023ec527-ac71-4381-aa70-af71d79b5597.md](log/2026-12-06-alexeys-macbook-air-2-release-train-023ec527-ac71-4381-aa70-af71d79b5597.md) — release-train-023ec527-ac71-4381-aa70-af71d79b5597

## Исторические планы

`docs/plans/` — планы фич с чек-листами. Это намерения, а не состояние кода.
