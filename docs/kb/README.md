<!-- Файл генерируется: npm run kb:index. Руками не правь, при конфликте перегенерируй. -->

# База знаний voiceAIChat

Точка входа для агента — корневой [AGENTS.md](../../AGENTS.md).
Правила ведения этой базы — [kb-workflow.md](kb-workflow.md).

## Темы

| Файл | Тема | Сверено | Статус |
|---|---|---|---|
| [admin-app.md](admin-app.md) | Frontend-модуль Administration: граница, store и подключение | 2026-10-07 | ✓ |
| [agent-api-access.md](agent-api-access.md) | External agent access through API tokens | 2026-12-20 | ✓ |
| [architecture.md](architecture.md) | Архитектура: кто с кем разговаривает | 2026-12-20 | ⚠ 6 коммит(ов) в areas после проверенного SHA: 1efb602dd chore(ui): pin Core UI 1.5.118 … |
| [clients.md](clients.md) | Клиенты и упаковка: web, desktop и agent-tray | 2026-12-20 | ✓ |
| [conventions.md](conventions.md) | Конвенции: код, тесты, гейты, коммиты | 2026-12-20 | ⚠ 4 коммит(ов) в areas после проверенного SHA: 1efb602dd chore(ui): pin Core UI 1.5.118 … |
| [conversation-groups.md](conversation-groups.md) | Группы и архив бесед | 2026-12-20 | ⚠ 1 коммит(ов) в areas после проверенного SHA: efe9e70dc fix(web): relay web_open of the Web service through the turn MCP proxy |
| [data-auth.md](data-auth.md) | Данные и доступ: SQLite, пользователи, роли | 2026-12-20 | ✓ |
| [deploy.md](deploy.md) | Деплой: Docker, HTTPS, прод-сервер, env | 2026-12-21 | ✓ |
| [features/ci-runner.md](features/ci-runner.md) | CI-раннер канбана (Авто-подготовка окружения для таска) | 2026-12-20 | ⚠ 1 коммит(ов) в areas после проверенного SHA: 3250fb4e0 fix(deploy): pass VC_MODEL_API_CONCURRENCY to the Core service |
| [features/development-preview.md](features/development-preview.md) | Development CI: isolated Docker preview and browser evidence | 2026-12-17 | ✓ |
| [features/feature-preview.md](features/feature-preview.md) | Feature-preview окружения задач | 2026-12-20 | ✓ |
| [features/kanban-assistant.md](features/kanban-assistant.md) | Канбан-ассистент: инструменты проекта, управление UI и оркестрация задач | 2026-12-20 | ⚠ 3 коммит(ов) в areas после проверенного SHA: 56bbd96b1 fix(studio): run a Studio project turn as tool-only instead of native plan … |
| [features/kb-usage.md](features/kb-usage.md) | Использование базы знаний (телеметрия и панель) | 2026-12-20 | ⚠ 2 коммит(ов) в areas после проверенного SHA: 56bbd96b1 fix(studio): run a Studio project turn as tool-only instead of native plan … |
| [features/llm-runners.md](features/llm-runners.md) | Исполнители LLM: контейнеры с claude/codex CLI | 2026-12-20 | ✓ |
| [features/make-browser.md](features/make-browser.md) | Make: браузер ассистента | 2026-12-20 | ⚠ 3 коммит(ов) в areas после проверенного SHA: 56bbd96b1 fix(studio): run a Studio project turn as tool-only instead of native plan … |
| [features/manual-qa.md](features/manual-qa.md) | Структурированное ручное QA | 2026-12-20 | ✓ |
| [features/merge-runner.md](features/merge-runner.md) | Merge-ран задачи: безопасное слияние в main | 2026-12-20 | ⚠ 2 коммит(ов) в areas после проверенного SHA: 56bbd96b1 fix(studio): run a Studio project turn as tool-only instead of native plan … |
| [features/playwright-reader.md](features/playwright-reader.md) | Playwright Reader и browser-runner | 2026-12-20 | ⚠ 1 коммит(ов) в areas после проверенного SHA: efe9e70dc fix(web): relay web_open of the Web service through the turn MCP proxy |
| [features/project-knowledge-base.md](features/project-knowledge-base.md) | База знаний проекта | 2026-12-17 | ✓ |
| [features/qa-stage-runs.md](features/qa-stage-runs.md) | Раны QA-этапов: отдельные сущности и вкладки карточки | 2026-12-20 | ✓ |
| [features/release-composition.md](features/release-composition.md) | Состав релиза из опубликованных выпусков приложений | 2026-12-19 | ✓ |
| [features/release-gate-plan.md](features/release-gate-plan.md) | Проверки по замене закреплённых архивов | 2026-12-17 | ✓ |
| [features/releases.md](features/releases.md) | Версионные release-ветки и публикация в production | 2026-12-20 | ⚠ 1 коммит(ов) в areas после проверенного SHA: 3250fb4e0 fix(deploy): pass VC_MODEL_API_CONCURRENCY to the Core service |
| [features/task-autopilot.md](features/task-autopilot.md) | Автопроход задачи по QA-конвейеру | 2026-12-20 | ✓ |
| [features/task-preparation.md](features/task-preparation.md) | Интерактивная подготовка задачи и Development Brief | 2026-12-20 | ✓ |
| [glossary.md](glossary.md) | Словарь терминов: роли, сервисы, стенды, выпуск, техника | 2026-12-17 | ✓ |
| [image-retouch.md](image-retouch.md) | Локальная AI-ретушь изображений | 2026-12-20 | ✓ |
| [kb-workflow.md](kb-workflow.md) | Как устроена и ведётся база знаний | 2026-12-17 | ✓ |
| [llm.md](llm.md) | LLM: claude/codex CLI, ходы, stream-json, gateway | 2026-12-20 | ✓ |
| [machines.md](machines.md) | Машины: компаньон-агент, политика, PTY, проводник | 2026-12-20 | ⚠ 3 коммит(ов) в areas после проверенного SHA: 56bbd96b1 fix(studio): run a Studio project turn as tool-only instead of native plan … |
| [modules.md](modules.md) | Module ownership map | 2026-12-02 | ✓ |
| [operations-app.md](operations-app.md) | Frontend-модуль Operations: граница, store и подключение | 2026-10-07 | ✓ |
| [projects.md](projects.md) | Проекты и канбан-доска | 2026-12-20 | ⚠ 3 коммит(ов) в areas после проверенного SHA: 56bbd96b1 fix(studio): run a Studio project turn as tool-only instead of native plan … |
| [protocol.md](protocol.md) | Контракт клиент↔сервер (REST, WS, мосты) | 2026-12-20 | ✓ |
| [server-internals.md](server-internals.md) | server-internals | 2026-12-20 | ⚠ 2 коммит(ов) в areas после проверенного SHA: 3e955f625 Merge dev into SISL-983 … |
| [shared.md](shared.md) | Общий пакет: типы, контракты и чистая логика | 2026-12-20 | ✓ |
| [stt-runner.md](stt-runner.md) | STT Runner: внутренний протокол, ресурсы и lifecycle | 2026-12-20 | ⚠ 1 коммит(ов) в areas после проверенного SHA: 3250fb4e0 fix(deploy): pass VC_MODEL_API_CONCURRENCY to the Core service |
| [stt-tts.md](stt-tts.md) | Речь: Whisper (STT) и Piper/say (TTS) | 2026-12-20 | ✓ |
| [testing-operations.md](testing-operations.md) | Разработка, тестирование, диагностика и эксплуатация | 2026-12-20 | ⚠ 5 коммит(ов) в areas после проверенного SHA: 1efb602dd chore(ui): pin Core UI 1.5.118 … |
| [tts-runner.md](tts-runner.md) | TTS Runner: ресурсный API, движки и жизненный цикл WAV | 2026-12-20 | ⚠ 1 коммит(ов) в areas после проверенного SHA: 3250fb4e0 fix(deploy): pass VC_MODEL_API_CONCURRENCY to the Core service |
| [ui.md](ui.md) | Интерфейс: React, store, remote-мосты и голосовой UX | 2026-12-20 | ⚠ 3 коммит(ов) в areas после проверенного SHA: 56bbd96b1 fix(studio): run a Studio project turn as tool-only instead of native plan … |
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

Всего записей: 1932. Последние:

- [2026-12-21-192-168-1-5-release-train-9c07a040-220d-4699-b3e0-e6936af49343.md](log/2026-12-21-192-168-1-5-release-train-9c07a040-220d-4699-b3e0-e6936af49343.md) — release-train-9c07a040-220d-4699-b3e0-e6936af49343
- [2026-12-20-model-api-concurrency-env.md](log/2026-12-20-model-api-concurrency-env.md) — 2026-12-20-model-api-concurrency-env
- [2026-12-20-alexeys-macbook-air-2-web-tools-plan-mode.md](log/2026-12-20-alexeys-macbook-air-2-web-tools-plan-mode.md) — web-tools-plan-mode
- [2026-12-20-alexeys-macbook-air-2-web-open-relay.md](log/2026-12-20-alexeys-macbook-air-2-web-open-relay.md) — web-open-relay
- [2026-12-20-alexeys-macbook-air-2-studio-project-turn-tool-only.md](log/2026-12-20-alexeys-macbook-air-2-studio-project-turn-tool-only.md) — studio-project-turn-tool-only
- [2026-12-20-alexeys-macbook-air-2-studio-live-evidence.md](log/2026-12-20-alexeys-macbook-air-2-studio-live-evidence.md) — studio-live-evidence
- [2026-12-20-alexeys-macbook-air-2-plan-confirm-operator-note.md](log/2026-12-20-alexeys-macbook-air-2-plan-confirm-operator-note.md) — plan-confirm-operator-note
- [2026-12-20-alexeys-macbook-air-2-gemma-direct.md](log/2026-12-20-alexeys-macbook-air-2-gemma-direct.md) — gemma-direct
- [2026-12-20-alexeys-macbook-air-2-gemma-claude-provider.md](log/2026-12-20-alexeys-macbook-air-2-gemma-claude-provider.md) — gemma-claude-provider
- [2026-12-20-192-168-1-5-web-chat-turns.md](log/2026-12-20-192-168-1-5-web-chat-turns.md) — web-chat-turns

## Исторические планы

`docs/plans/` — планы фич с чек-листами. Это намерения, а не состояние кода.
