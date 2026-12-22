<!-- Файл генерируется: npm run kb:index. Руками не правь, при конфликте перегенерируй. -->

# База знаний voiceAIChat

Точка входа для агента — корневой [AGENTS.md](../../AGENTS.md).
Правила ведения этой базы — [kb-workflow.md](kb-workflow.md).

## Темы

| Файл | Тема | Сверено | Статус |
|---|---|---|---|
| [admin-app.md](admin-app.md) | Frontend-модуль Administration: граница, store и подключение | 2026-10-07 | ✓ |
| [agent-api-access.md](agent-api-access.md) | External agent access through API tokens | 2026-12-22 | ✓ |
| [architecture.md](architecture.md) | Архитектура: кто с кем разговаривает | 2026-12-21 | ⚠ 10 коммит(ов) в areas после проверенного SHA: 93b3e14ea feat(speech): let a browser on another site call the speech proxy … |
| [clients.md](clients.md) | Клиенты и упаковка: web, desktop и agent-tray | 2026-12-21 | ⚠ 1 коммит(ов) в areas после проверенного SHA: 93b3e14ea feat(speech): let a browser on another site call the speech proxy |
| [conventions.md](conventions.md) | Конвенции: код, тесты, гейты, коммиты | 2026-12-21 | ⚠ 9 коммит(ов) в areas после проверенного SHA: 127166efc chore(ui): pin Core UI 1.5.130 … |
| [conversation-groups.md](conversation-groups.md) | Группы и архив бесед | 2026-12-21 | ⚠ 1 коммит(ов) в areas после проверенного SHA: e6176c523 fix(settings): apply settings PUTs atomically under a row lock |
| [data-auth.md](data-auth.md) | Данные и доступ: SQLite, пользователи, роли | 2026-12-22 | ⚠ 1 коммит(ов) в areas после проверенного SHA: 93b3e14ea feat(speech): let a browser on another site call the speech proxy |
| [deploy.md](deploy.md) | Деплой: Docker, HTTPS, прод-сервер, env | 2026-12-22 | ⚠ 1 коммит(ов) в areas после проверенного SHA: a532218f7 fix(compose): pass VC_SPEECH_CORS_ORIGINS to the Core container (#1224) |
| [features/ci-runner.md](features/ci-runner.md) | CI-раннер канбана (Авто-подготовка окружения для таска) | 2026-12-21 | ⚠ 4 коммит(ов) в areas после проверенного SHA: a532218f7 fix(compose): pass VC_SPEECH_CORS_ORIGINS to the Core container (#1224) … |
| [features/development-preview.md](features/development-preview.md) | Development CI: isolated Docker preview and browser evidence | 2026-12-17 | ✓ |
| [features/feature-preview.md](features/feature-preview.md) | Feature-preview окружения задач | 2026-12-21 | ✓ |
| [features/kanban-assistant.md](features/kanban-assistant.md) | Канбан-ассистент: инструменты проекта, управление UI и оркестрация задач | 2026-12-21 | ⚠ 2 коммит(ов) в areas после проверенного SHA: 93b3e14ea feat(speech): let a browser on another site call the speech proxy … |
| [features/kb-usage.md](features/kb-usage.md) | Использование базы знаний (телеметрия и панель) | 2026-12-22 | ⚠ 1 коммит(ов) в areas после проверенного SHA: 93b3e14ea feat(speech): let a browser on another site call the speech proxy |
| [features/llm-runners.md](features/llm-runners.md) | Исполнители LLM: контейнеры с claude/codex CLI | 2026-12-21 | ⚠ 1 коммит(ов) в areas после проверенного SHA: 93b3e14ea feat(speech): let a browser on another site call the speech proxy |
| [features/make-browser.md](features/make-browser.md) | Make: браузер ассистента | 2026-12-21 | ⚠ 2 коммит(ов) в areas после проверенного SHA: 93b3e14ea feat(speech): let a browser on another site call the speech proxy … |
| [features/manual-qa.md](features/manual-qa.md) | Структурированное ручное QA | 2026-12-21 | ⚠ 1 коммит(ов) в areas после проверенного SHA: 93b3e14ea feat(speech): let a browser on another site call the speech proxy |
| [features/merge-runner.md](features/merge-runner.md) | Merge-ран задачи: безопасное слияние в main | 2026-12-21 | ⚠ 1 коммит(ов) в areas после проверенного SHA: 93b3e14ea feat(speech): let a browser on another site call the speech proxy |
| [features/playwright-reader.md](features/playwright-reader.md) | Playwright Reader и browser-runner | 2026-12-21 | ⚠ 1 коммит(ов) в areas после проверенного SHA: e6176c523 fix(settings): apply settings PUTs atomically under a row lock |
| [features/project-knowledge-base.md](features/project-knowledge-base.md) | База знаний проекта | 2026-12-21 | ✓ |
| [features/qa-stage-runs.md](features/qa-stage-runs.md) | Раны QA-этапов: отдельные сущности и вкладки карточки | 2026-12-21 | ⚠ 1 коммит(ов) в areas после проверенного SHA: 93b3e14ea feat(speech): let a browser on another site call the speech proxy |
| [features/release-composition.md](features/release-composition.md) | Состав релиза из опубликованных выпусков приложений | 2026-12-19 | ✓ |
| [features/release-gate-plan.md](features/release-gate-plan.md) | Проверки по замене закреплённых архивов | 2026-12-17 | ✓ |
| [features/releases.md](features/releases.md) | Версионные release-ветки и публикация в production | 2026-12-21 | ⚠ 4 коммит(ов) в areas после проверенного SHA: a532218f7 fix(compose): pass VC_SPEECH_CORS_ORIGINS to the Core container (#1224) … |
| [features/task-autopilot.md](features/task-autopilot.md) | Автопроход задачи по QA-конвейеру | 2026-12-21 | ✓ |
| [features/task-preparation.md](features/task-preparation.md) | Интерактивная подготовка задачи и Development Brief | 2026-12-21 | ⚠ 1 коммит(ов) в areas после проверенного SHA: 93b3e14ea feat(speech): let a browser on another site call the speech proxy |
| [glossary.md](glossary.md) | Словарь терминов: роли, сервисы, стенды, выпуск, техника | 2026-12-17 | ✓ |
| [image-retouch.md](image-retouch.md) | Локальная AI-ретушь изображений | 2026-12-21 | ⚠ 1 коммит(ов) в areas после проверенного SHA: 93b3e14ea feat(speech): let a browser on another site call the speech proxy |
| [kb-workflow.md](kb-workflow.md) | Как устроена и ведётся база знаний | 2026-12-17 | ✓ |
| [llm.md](llm.md) | LLM: claude/codex CLI, ходы, stream-json, gateway | 2026-12-21 | ⚠ 1 коммит(ов) в areas после проверенного SHA: 93b3e14ea feat(speech): let a browser on another site call the speech proxy |
| [machines.md](machines.md) | Машины: компаньон-агент, политика, PTY, проводник | 2026-12-21 | ⚠ 1 коммит(ов) в areas после проверенного SHA: e6176c523 fix(settings): apply settings PUTs atomically under a row lock |
| [modules.md](modules.md) | Module ownership map | 2026-12-02 | ✓ |
| [operations-app.md](operations-app.md) | Frontend-модуль Operations: граница, store и подключение | 2026-10-07 | ✓ |
| [projects.md](projects.md) | Проекты и канбан-доска | 2026-12-21 | ⚠ 1 коммит(ов) в areas после проверенного SHA: e6176c523 fix(settings): apply settings PUTs atomically under a row lock |
| [protocol.md](protocol.md) | Контракт клиент↔сервер (REST, WS, мосты) | 2026-12-21 | ⚠ 2 коммит(ов) в areas после проверенного SHA: 93b3e14ea feat(speech): let a browser on another site call the speech proxy … |
| [server-internals.md](server-internals.md) | server-internals | 2026-12-22 | ⚠ 1 коммит(ов) в areas после проверенного SHA: 93b3e14ea feat(speech): let a browser on another site call the speech proxy |
| [shared.md](shared.md) | Общий пакет: типы, контракты и чистая логика | 2026-12-21 | ✓ |
| [stt-runner.md](stt-runner.md) | STT Runner: внутренний протокол, ресурсы и lifecycle | 2026-12-21 | ⚠ 4 коммит(ов) в areas после проверенного SHA: a532218f7 fix(compose): pass VC_SPEECH_CORS_ORIGINS to the Core container (#1224) … |
| [stt-tts.md](stt-tts.md) | Речь: Whisper (STT) и Piper/say (TTS) | 2026-12-20 | ⚠ 4 коммит(ов) в areas после проверенного SHA: 93b3e14ea feat(speech): let a browser on another site call the speech proxy … |
| [testing-operations.md](testing-operations.md) | Разработка, тестирование, диагностика и эксплуатация | 2026-12-22 | ⚠ 3 коммит(ов) в areas после проверенного SHA: a532218f7 fix(compose): pass VC_SPEECH_CORS_ORIGINS to the Core container (#1224) … |
| [tts-runner.md](tts-runner.md) | TTS Runner: ресурсный API, движки и жизненный цикл WAV | 2026-12-21 | ⚠ 6 коммит(ов) в areas после проверенного SHA: a532218f7 fix(compose): pass VC_SPEECH_CORS_ORIGINS to the Core container (#1224) … |
| [ui.md](ui.md) | Интерфейс: React, store, remote-мосты и голосовой UX | 2026-12-21 | ⚠ 2 коммит(ов) в areas после проверенного SHA: 93b3e14ea feat(speech): let a browser on another site call the speech proxy … |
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

Всего записей: 1990. Последние:

- [2026-12-22-alexeys-macbook-air-2-settings-atomic-patch.md](log/2026-12-22-alexeys-macbook-air-2-settings-atomic-patch.md) — settings-atomic-patch
- [2026-12-22-192-168-1-5-tts-wait-aac.md](log/2026-12-22-192-168-1-5-tts-wait-aac.md) — tts-wait-aac
- [2026-12-22-192-168-1-5-tts-synth-ahead.md](log/2026-12-22-192-168-1-5-tts-synth-ahead.md) — tts-synth-ahead
- [2026-12-22-192-168-1-5-speech-browser-direct.md](log/2026-12-22-192-168-1-5-speech-browser-direct.md) — speech-browser-direct
- [2026-12-22-192-168-1-5-release-train-c71e3801-e64a-460c-84de-753203b8e91c.md](log/2026-12-22-192-168-1-5-release-train-c71e3801-e64a-460c-84de-753203b8e91c.md) — release-train-c71e3801-e64a-460c-84de-753203b8e91c
- [2026-12-22-192-168-1-5-release-train-b193bb1e-25ec-4d79-b5f1-0a9d7b069d90.md](log/2026-12-22-192-168-1-5-release-train-b193bb1e-25ec-4d79-b5f1-0a9d7b069d90.md) — release-train-b193bb1e-25ec-4d79-b5f1-0a9d7b069d90
- [2026-12-22-192-168-1-5-release-train-8680b1dc-1ee2-46d3-999e-221299f01a30.md](log/2026-12-22-192-168-1-5-release-train-8680b1dc-1ee2-46d3-999e-221299f01a30.md) — release-train-8680b1dc-1ee2-46d3-999e-221299f01a30
- [2026-12-22-192-168-1-5-release-train-7df01b88-48f7-446f-989c-79108c9e597d.md](log/2026-12-22-192-168-1-5-release-train-7df01b88-48f7-446f-989c-79108c9e597d.md) — release-train-7df01b88-48f7-446f-989c-79108c9e597d
- [2026-12-22-192-168-1-5-release-train-7aff3069-7291-43c4-810f-5859079b19ed.md](log/2026-12-22-192-168-1-5-release-train-7aff3069-7291-43c4-810f-5859079b19ed.md) — release-train-7aff3069-7291-43c4-810f-5859079b19ed
- [2026-12-22-192-168-1-5-release-train-439fe2dc-8bb0-4a10-abd5-2fe88a4c82fd.md](log/2026-12-22-192-168-1-5-release-train-439fe2dc-8bb0-4a10-abd5-2fe88a4c82fd.md) — release-train-439fe2dc-8bb0-4a10-abd5-2fe88a4c82fd

## Исторические планы

`docs/plans/` — планы фич с чек-листами. Это намерения, а не состояние кода.
