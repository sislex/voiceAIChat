<!-- Файл генерируется: npm run kb:index. Руками не правь, при конфликте перегенерируй. -->

# База знаний voiceAIChat

Точка входа для агента — корневой [AGENTS.md](../../AGENTS.md).
Правила ведения этой базы — [kb-workflow.md](kb-workflow.md).

## Темы

| Файл | Тема | Сверено | Статус |
|---|---|---|---|
| [admin-app.md](admin-app.md) | Frontend-модуль Administration: граница, store и подключение | 2026-10-07 | ✓ |
| [agent-api-access.md](agent-api-access.md) | External agent access through API tokens | 2026-12-16 | ✓ |
| [architecture.md](architecture.md) | Архитектура: кто с кем разговаривает | 2026-12-16 | ⚠ 1 коммит(ов) в areas после проверенного SHA: 8097c791d Pin release train 96b8b4ac-14ca-4067-868f-fcf1c59d809d |
| [clients.md](clients.md) | Клиенты и упаковка: web, desktop и agent-tray | 2026-12-16 | ✓ |
| [conventions.md](conventions.md) | Конвенции: код, тесты, гейты, коммиты | 2026-12-16 | ⚠ 2 коммит(ов) в areas после проверенного SHA: 8097c791d Pin release train 96b8b4ac-14ca-4067-868f-fcf1c59d809d … |
| [conversation-groups.md](conversation-groups.md) | Группы и архив бесед | 2026-12-16 | ✓ |
| [data-auth.md](data-auth.md) | Данные и доступ: SQLite, пользователи, роли | 2026-12-16 | ✓ |
| [deploy.md](deploy.md) | Деплой: Docker, HTTPS, прод-сервер, env | 2026-12-16 | ✓ |
| [features/ci-runner.md](features/ci-runner.md) | CI-раннер канбана (Авто-подготовка окружения для таска) | 2026-12-16 | ⚠ 1 коммит(ов) в areas после проверенного SHA: 8097c791d Pin release train 96b8b4ac-14ca-4067-868f-fcf1c59d809d |
| [features/development-preview.md](features/development-preview.md) | Development CI: isolated Docker preview and browser evidence | 2026-11-09 | ✓ |
| [features/feature-preview.md](features/feature-preview.md) | Feature-preview окружения задач | 2026-12-16 | ✓ |
| [features/kanban-assistant.md](features/kanban-assistant.md) | Канбан-ассистент: инструменты проекта, управление UI и оркестрация задач | 2026-12-16 | ✓ |
| [features/kb-usage.md](features/kb-usage.md) | Использование базы знаний (телеметрия и панель) | 2026-12-17 | ✓ |
| [features/llm-runners.md](features/llm-runners.md) | Исполнители LLM: контейнеры с claude/codex CLI | 2026-12-16 | ✓ |
| [features/make-browser.md](features/make-browser.md) | Make: браузер ассистента | 2026-12-16 | ✓ |
| [features/manual-qa.md](features/manual-qa.md) | Структурированное ручное QA | 2026-12-16 | ✓ |
| [features/merge-runner.md](features/merge-runner.md) | Merge-ран задачи: безопасное слияние в main | 2026-12-16 | ✓ |
| [features/playwright-reader.md](features/playwright-reader.md) | Playwright Reader и browser-runner | 2026-12-16 | ✓ |
| [features/project-knowledge-base.md](features/project-knowledge-base.md) | База знаний проекта | 2026-12-16 | ✓ |
| [features/qa-stage-runs.md](features/qa-stage-runs.md) | Раны QA-этапов: отдельные сущности и вкладки карточки | 2026-12-16 | ✓ |
| [features/release-composition.md](features/release-composition.md) | Состав релиза из опубликованных выпусков приложений | 2026-11-02 | ✓ |
| [features/release-gate-plan.md](features/release-gate-plan.md) | Проверки по замене закреплённых архивов | 2026-12-09 | ✓ |
| [features/releases.md](features/releases.md) | Версионные release-ветки и публикация в production | 2026-12-16 | ⚠ 1 коммит(ов) в areas после проверенного SHA: 8097c791d Pin release train 96b8b4ac-14ca-4067-868f-fcf1c59d809d |
| [features/task-autopilot.md](features/task-autopilot.md) | Автопроход задачи по QA-конвейеру | 2026-12-16 | ✓ |
| [features/task-preparation.md](features/task-preparation.md) | Интерактивная подготовка задачи и Development Brief | 2026-12-16 | ✓ |
| [glossary.md](glossary.md) | Словарь терминов: роли, сервисы, стенды, выпуск, техника | 2026-12-16 | ✓ |
| [image-retouch.md](image-retouch.md) | Локальная AI-ретушь изображений | 2026-12-16 | ✓ |
| [kb-workflow.md](kb-workflow.md) | Как устроена и ведётся база знаний | 2026-12-03 | ✓ |
| [llm.md](llm.md) | LLM: claude/codex CLI, ходы, stream-json, gateway | 2026-12-16 | ✓ |
| [machines.md](machines.md) | Машины: компаньон-агент, политика, PTY, проводник | 2026-12-16 | ✓ |
| [modules.md](modules.md) | Module ownership map | 2026-12-02 | ✓ |
| [operations-app.md](operations-app.md) | Frontend-модуль Operations: граница, store и подключение | 2026-10-07 | ✓ |
| [projects.md](projects.md) | Проекты и канбан-доска | 2026-12-16 | ✓ |
| [protocol.md](protocol.md) | Контракт клиент↔сервер (REST, WS, мосты) | 2026-12-16 | ✓ |
| [server-internals.md](server-internals.md) | server-internals | 2026-12-17 | ✓ |
| [shared.md](shared.md) | Общий пакет: типы, контракты и чистая логика | 2026-12-16 | ✓ |
| [stt-runner.md](stt-runner.md) | STT Runner: внутренний протокол, ресурсы и lifecycle | 2026-12-16 | ⚠ 1 коммит(ов) в areas после проверенного SHA: 8097c791d Pin release train 96b8b4ac-14ca-4067-868f-fcf1c59d809d |
| [stt-tts.md](stt-tts.md) | Речь: Whisper (STT) и Piper/say (TTS) | 2026-12-12 | ✓ |
| [testing-operations.md](testing-operations.md) | Разработка, тестирование, диагностика и эксплуатация | 2026-12-16 | ⚠ 1 коммит(ов) в areas после проверенного SHA: 8097c791d Pin release train 96b8b4ac-14ca-4067-868f-fcf1c59d809d |
| [tts-runner.md](tts-runner.md) | TTS Runner: ресурсный API, движки и жизненный цикл WAV | 2026-12-16 | ⚠ 1 коммит(ов) в areas после проверенного SHA: 8097c791d Pin release train 96b8b4ac-14ca-4067-868f-fcf1c59d809d |
| [ui.md](ui.md) | Интерфейс: React, store, remote-мосты и голосовой UX | 2026-12-16 | ✓ |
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

Всего записей: 1803. Последние:

- [2026-12-17-alexeys-macbook-air-2-release-train-start-applications.md](log/2026-12-17-alexeys-macbook-air-2-release-train-start-applications.md) — release-train-start-applications
- [2026-12-16-alexeys-macbook-air-2-worktree-clone-glossary.md](log/2026-12-16-alexeys-macbook-air-2-worktree-clone-glossary.md) — worktree-clone-glossary
- [2026-12-16-alexeys-macbook-air-2-storage-path-locale-order.md](log/2026-12-16-alexeys-macbook-air-2-storage-path-locale-order.md) — storage-path-locale-order
- [2026-12-16-alexeys-macbook-air-2-sk-188-storage-recovery.md](log/2026-12-16-alexeys-macbook-air-2-sk-188-storage-recovery.md) — sk-188-storage-recovery
- [2026-12-16-alexeys-macbook-air-2-sk-186-git-exclude.md](log/2026-12-16-alexeys-macbook-air-2-sk-186-git-exclude.md) — sk-186-git-exclude
- [2026-12-16-alexeys-macbook-air-2-sk-186-dependency-store.md](log/2026-12-16-alexeys-macbook-air-2-sk-186-dependency-store.md) — sk-186-dependency-store
- [2026-12-16-alexeys-macbook-air-2-sisl-939-core-ui-attachment-viewer.md](log/2026-12-16-alexeys-macbook-air-2-sisl-939-core-ui-attachment-viewer.md) — sisl-939-core-ui-attachment-viewer
- [2026-12-16-alexeys-macbook-air-2-sisl-939-core-areas.md](log/2026-12-16-alexeys-macbook-air-2-sisl-939-core-areas.md) — sisl-939-core-areas
- [2026-12-16-alexeys-macbook-air-2-sisl-937.md](log/2026-12-16-alexeys-macbook-air-2-sisl-937.md) — sisl-937
- [2026-12-16-alexeys-macbook-air-2-sisl-931-operator-mode.md](log/2026-12-16-alexeys-macbook-air-2-sisl-931-operator-mode.md) — sisl-931-operator-mode

## Исторические планы

`docs/plans/` — планы фич с чек-листами. Это намерения, а не состояние кода.
