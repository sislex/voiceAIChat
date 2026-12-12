<!-- Файл генерируется: npm run kb:index. Руками не правь, при конфликте перегенерируй. -->

# База знаний voiceAIChat

Точка входа для агента — корневой [AGENTS.md](../../AGENTS.md).
Правила ведения этой базы — [kb-workflow.md](kb-workflow.md).

## Темы

| Файл | Тема | Сверено | Статус |
|---|---|---|---|
| [admin-app.md](admin-app.md) | Frontend-модуль Administration: граница, store и подключение | 2026-10-07 | ✓ |
| [agent-api-access.md](agent-api-access.md) | External agent access through API tokens | 2026-12-09 | ⚠ 3 коммит(ов) в areas после проверенного SHA: b531346a7 fix(chat): validate queue integration and snapshot ownership … |
| [architecture.md](architecture.md) | Архитектура: кто с кем разговаривает | 2026-12-09 | ⚠ 10 коммит(ов) в areas после проверенного SHA: ac60bef71 chore(ui): pin Core UI 1.5.80 … |
| [clients.md](clients.md) | Клиенты и упаковка: web, desktop и agent-tray | 2026-12-09 | ⚠ 1 коммит(ов) в areas после проверенного SHA: b531346a7 fix(chat): validate queue integration and snapshot ownership |
| [conventions.md](conventions.md) | Конвенции: код, тесты, гейты, коммиты | 2026-12-09 | ⚠ 7 коммит(ов) в areas после проверенного SHA: ac60bef71 chore(ui): pin Core UI 1.5.80 … |
| [conversation-groups.md](conversation-groups.md) | Группы и архив бесед | 2026-12-12 | ⚠ 1 коммит(ов) в areas после проверенного SHA: 004dd7fad feat(codex): add gpt-6.3-astra to the model menu |
| [data-auth.md](data-auth.md) | Данные и доступ: SQLite, пользователи, роли | 2026-12-12 | ⚠ 1 коммит(ов) в areas после проверенного SHA: 004dd7fad feat(codex): add gpt-6.3-astra to the model menu |
| [deploy.md](deploy.md) | Деплой: Docker, HTTPS, прод-сервер, env | 2026-12-12 | ✓ |
| [features/ci-runner.md](features/ci-runner.md) | CI-раннер канбана (Авто-подготовка окружения для таска) | 2026-12-12 | ✓ |
| [features/development-preview.md](features/development-preview.md) | Development CI: isolated Docker preview and browser evidence | 2026-11-09 | ✓ |
| [features/feature-preview.md](features/feature-preview.md) | Feature-preview окружения задач | 2026-12-12 | ✓ |
| [features/kanban-assistant.md](features/kanban-assistant.md) | Канбан-ассистент: инструменты проекта, управление UI и оркестрация задач | 2026-12-12 | ✓ |
| [features/kb-usage.md](features/kb-usage.md) | Использование базы знаний (телеметрия и панель) | 2026-12-12 | ✓ |
| [features/llm-runners.md](features/llm-runners.md) | Исполнители LLM: контейнеры с claude/codex CLI | 2026-12-09 | ⚠ 1 коммит(ов) в areas после проверенного SHA: b531346a7 fix(chat): validate queue integration and snapshot ownership |
| [features/make-browser.md](features/make-browser.md) | Make: браузер ассистента | 2026-12-09 | ⚠ 4 коммит(ов) в areas после проверенного SHA: 05e1646ea feat(chat): preview latest messages and delete history suffix … |
| [features/manual-qa.md](features/manual-qa.md) | Структурированное ручное QA | 2026-12-12 | ✓ |
| [features/merge-runner.md](features/merge-runner.md) | Merge-ран задачи: безопасное слияние в main | 2026-12-12 | ✓ |
| [features/playwright-reader.md](features/playwright-reader.md) | Playwright Reader и browser-runner | 2026-12-12 | ⚠ 1 коммит(ов) в areas после проверенного SHA: 004dd7fad feat(codex): add gpt-6.3-astra to the model menu |
| [features/project-knowledge-base.md](features/project-knowledge-base.md) | База знаний проекта | 2026-12-03 | ✓ |
| [features/qa-stage-runs.md](features/qa-stage-runs.md) | Раны QA-этапов: отдельные сущности и вкладки карточки | 2026-12-12 | ✓ |
| [features/release-composition.md](features/release-composition.md) | Состав релиза из опубликованных выпусков приложений | 2026-11-02 | ✓ |
| [features/release-gate-plan.md](features/release-gate-plan.md) | Проверки по замене закреплённых архивов | 2026-12-09 | ✓ |
| [features/releases.md](features/releases.md) | Версионные release-ветки и публикация в production | 2026-12-12 | ✓ |
| [features/task-autopilot.md](features/task-autopilot.md) | Автопроход задачи по QA-конвейеру | 2026-12-12 | ✓ |
| [features/task-preparation.md](features/task-preparation.md) | Интерактивная подготовка задачи и Development Brief | 2026-12-12 | ✓ |
| [glossary.md](glossary.md) | Словарь терминов: роли, сервисы, стенды, выпуск, техника | 2026-11-01 | ✓ |
| [image-retouch.md](image-retouch.md) | Локальная AI-ретушь изображений | 2026-12-12 | ⚠ 1 коммит(ов) в areas после проверенного SHA: 004dd7fad feat(codex): add gpt-6.3-astra to the model menu |
| [kb-workflow.md](kb-workflow.md) | Как устроена и ведётся база знаний | 2026-12-03 | ✓ |
| [llm.md](llm.md) | LLM: claude/codex CLI, ходы, stream-json, gateway | 2026-12-12 | ✓ |
| [machines.md](machines.md) | Машины: компаньон-агент, политика, PTY, проводник | 2026-12-12 | ✓ |
| [modules.md](modules.md) | Module ownership map | 2026-12-02 | ✓ |
| [operations-app.md](operations-app.md) | Frontend-модуль Operations: граница, store и подключение | 2026-10-07 | ✓ |
| [projects.md](projects.md) | Проекты и канбан-доска | 2026-12-12 | ⚠ 1 коммит(ов) в areas после проверенного SHA: 004dd7fad feat(codex): add gpt-6.3-astra to the model menu |
| [protocol.md](protocol.md) | Контракт клиент↔сервер (REST, WS, мосты) | 2026-12-12 | ✓ |
| [server-internals.md](server-internals.md) | server-internals | 2026-12-12 | ✓ |
| [shared.md](shared.md) | Общий пакет: типы, контракты и чистая логика | 2026-12-12 | ✓ |
| [stt-runner.md](stt-runner.md) | STT Runner: внутренний протокол, ресурсы и lifecycle | 2026-12-09 | ⚠ 15 коммит(ов) в areas после проверенного SHA: 0eebfe771 Pin release train 3da53d72-e28d-4669-a0f5-53fbf962e91b … |
| [stt-tts.md](stt-tts.md) | Речь: Whisper (STT) и Piper/say (TTS) | 2026-12-09 | ⚠ 1 коммит(ов) в areas после проверенного SHA: b678e71a1 feat(minimal): dev stand can use an external storage service |
| [testing-operations.md](testing-operations.md) | Разработка, тестирование, диагностика и эксплуатация | 2026-12-09 | ⚠ 20 коммит(ов) в areas после проверенного SHA: b678e71a1 feat(minimal): dev stand can use an external storage service … |
| [tts-runner.md](tts-runner.md) | TTS Runner: ресурсный API, движки и жизненный цикл WAV | 2026-12-09 | ⚠ 15 коммит(ов) в areas после проверенного SHA: 0eebfe771 Pin release train 3da53d72-e28d-4669-a0f5-53fbf962e91b … |
| [ui.md](ui.md) | Интерфейс: React, store, remote-мосты и голосовой UX | 2026-12-12 | ✓ |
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

Всего записей: 1736. Последние:

- [2026-12-12-mac-release-train-b80cd84f-b5e5-469d-9914-3e87676d0e1e.md](log/2026-12-12-mac-release-train-b80cd84f-b5e5-469d-9914-3e87676d0e1e.md) — release-train-b80cd84f-b5e5-469d-9914-3e87676d0e1e
- [2026-12-12-mac-project-preview-npm-diagnostics-kb.md](log/2026-12-12-mac-project-preview-npm-diagnostics-kb.md) — project-preview-npm-diagnostics-kb
- [2026-12-12-mac-preview-install-diagnostics.md](log/2026-12-12-mac-preview-install-diagnostics.md) — preview-install-diagnostics
- [2026-12-12-mac-minimal-external-storage.md](log/2026-12-12-mac-minimal-external-storage.md) — minimal-external-storage
- [2026-12-12-mac-codex-kb-gate-repair.md](log/2026-12-12-mac-codex-kb-gate-repair.md) — codex-kb-gate-repair
- [2026-12-12-mac-codex-catalog-prices.md](log/2026-12-12-mac-codex-catalog-prices.md) — codex-catalog-prices
- [2026-12-12-mac-codex-catalog-20261212.md](log/2026-12-12-mac-codex-catalog-20261212.md) — codex-catalog-20261212
- [2026-12-12-alexeys-macbook-air-2-release-train-f5c28c46-3791-4a0e-91d1-73fd53b93499.md](log/2026-12-12-alexeys-macbook-air-2-release-train-f5c28c46-3791-4a0e-91d1-73fd53b93499.md) — release-train-f5c28c46-3791-4a0e-91d1-73fd53b93499
- [2026-12-12-alexeys-macbook-air-2-codex-gpt-6-3-astra.md](log/2026-12-12-alexeys-macbook-air-2-codex-gpt-6-3-astra.md) — codex-gpt-6-3-astra
- [2026-12-11-mac-release-train-b8f33a43-4686-4954-a927-1960343f1b20.md](log/2026-12-11-mac-release-train-b8f33a43-4686-4954-a927-1960343f1b20.md) — release-train-b8f33a43-4686-4954-a927-1960343f1b20

## Исторические планы

`docs/plans/` — планы фич с чек-листами. Это намерения, а не состояние кода.
