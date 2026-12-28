---
title: Интерактивная подготовка задачи и Development Brief
aliases:
  - task-preparation
updated: 2026-12-25
checked: a7cbda58d


areas:
  - packages/shared/src/qa.ts
  - packages/shared/src/ipc.ts
  - apps/server/src/db/schema.ts
  - apps/server/src/db/database.ts
  - apps/server/src/server.ts
  - apps/server/src/kanban
  - apps/server/src/kanbanBridge
  - apps/server/src/db/repos/tasks.ts
---

# Интерактивная подготовка задачи и Development Brief

## Current Core boundary

Core retains `DevelopmentReadiness` and its pure gate in `qa.ts`, the SQL
schema and board readers. Attempt/event/question workflow methods have been
removed from `db/repos/tasks.ts`. Preparation persistence operations, execution,
strict response parsing and REST routes belong to Kanban. Core's bridge delivers
`preparationRun` updates and provides machine, KB and upload access.

The [ownership map](../projects.md#kanban-implementation-ownership) explains
extracted paths in the retained detailed sections below. Manager and UI paths
are owner migration references, not local Core implementations.

## Попытки и жизненный цикл

Подготовка к разработке — отдельный read-only LLM-ран задачи. Сервер создаёт запись попытки в `task_preparation_runs` с уникальным id, возрастающим внутри задачи номером, моделью, безопасным `profileId` (короткий SHA-256 идентификатора пользователя), статусом, фазой и временными отметками. Активной считается попытка в `queued`, `running`, `waiting_for_answer` или `validating`; частичный уникальный индекс разрешает не более одной такой попытки на задачу. Повтор после `failed`, `cancelled` или `blocked` создаёт новую запись, а терминальные попытки переходами больше не изменяются. Полные множества статусов и фаз заданы в `packages/shared/src/qa.ts`.

При старте задача переносится в единственную колонку с семантикой `preparation`. Вкладка до старта независимо загружает общий каталог LLM и `CiTaskMachines`, выбирает effective project machine (либо первую доступную online-машину с явным сообщением о fallback) и разрешает разовый выбор машины, исполнителя, провайдера и модели. В `TaskPreparationTab` значение option селектора «Машина подготовки» остаётся `agentId`, а видимая подпись берётся из непустого `trim()` имени и иначе падает обратно на `agentId`; варианты с пустым `agentId` отбрасываются. Явный launch-selection сервер повторно проверяет по членству проекта, рабочему пути, online-статусу и персональному deny-list; стабильные ошибки `unknown_machine`, `machine_offline` и `model_unavailable` возвращаются до создания попытки без скрытой подмены. Проверенные `machineId/machineName` и `llmEngineId/provider/model` атомарно сохраняются в `task_preparation_runs` и далее служат единственным источником первого запроса, продолжения, correction и recovery; изменение проекта влияет только на новые попытки. Старые вызовы без launch-selection сохраняют совместимый project-effective fallback. Фактический снимок отображается в ленте, а историческая запись без машины помечается как legacy. Для Git-проекта LLM подготовки не запускается, пока серверный preflight не подтвердит актуальную базовую ветку в выбранной рабочей директории: clean worktree, ожидаемая ветка, успешный fetch + fast-forward и точное совпадение SHA с `origin/<base>`. Подтверждённый SHA пишется в системный лог попытки. Пустой каталог рабочей директории preflight клонирует сам по `gitUrl` проекта. Dirty-копия и оставленная в ней ветка задачи не останавливают подготовку: preflight прячет чужие правки в stash `vc-autosync-<UTC>`, возвращает копию на базовую ветку и пишет в системный лог попытки строку «Общая копия проекта приведена в порядок автоматически: …» с командой возврата спрятанного (детали — [machines.md](../machines.md)). Таймаут команды и недоступность машины на переподключении агента preflight повторяет сам (`syncProjectWithRetry` в `apps/server/src/projectSync.ts`, три попытки с паузой 2 с): скрипт идемпотентен, а разовый сетевой сбой раньше ронял всю попытку и требовал ручного «Повторить». Осознанные отказы скрипта (ненулевой код) не повторяются. Нет машины, каталог непустой и не Git, stash невозможен (например незавершённый merge с конфликтом), ветку не удалось переключить, базовая ветка разошлась с origin или origin недоступен после повторов — попытка завершается ошибкой без запуска модели на устаревшем коде. После рестарта сервер помечает незавершённые `queued`/`running`/`validating` попытки ошибочными; ожидающая ответа попытка остаётся сохранённой. Отмена допустима для всех активных статусов, идемпотентно завершает попытку, отменяет живой CLI-handle и оставляет терминальное событие.

The preparation preflight requires a full `BASE_SHA` even when Git exits successfully.
Quiet fetch and `merge --ff-only --no-stat` keep large updates from displacing the
SHA and any `AUTOHEAL` notice from the agent's 200 KiB output buffer.

### Nested repositories blocking shared-copy preflight

The shared-copy script in `apps/server/src/server.ts` runs `git stash push --include-untracked`, then checks `git status --porcelain --untracked-files=all` again and exits with code 66 if entries remain. Nested repositories and linked worktrees can remain untracked after this stash; an autosync stash may be empty and must not be treated as a backup of their contents. Renaming their parent directory inside the shared checkout does not resolve the failure.

Inspect each nested repository's HEAD, branch and status before recovery. Preserve the repositories outside the shared checkout. For a linked worktree moved manually, `git worktree repair <current-path>` restores its registration; then `git worktree move <current-path> <external-path>` relocates it correctly. Move a standalone repository together with its `.git` directory. Do not prune the stale registration or delete the nested directories as a substitute for preserving the work. Check dependency links as well: absolute links in `node_modules` may still point to the former location.

After relocation, verify preserved HEADs and statuses, correct worktree registration, an empty shared-copy porcelain status, the expected base branch, successful fetch and fast-forward, and equality of HEAD with `origin/<base>`. These Git checks establish the preflight conditions; they do not prove that a new application-level turn has run successfully.

## События, вопросы и продолжение

Хронология хранится append-only в `task_preparation_events`. Каждая запись имеет `eventId`, `attemptId`, timestamp, тип, фазу и текст; пара `(attempt_id, sequence)` уникальна. `appendTaskPreparationEvent` вычисляет и записывает следующий sequence в SQLite-транзакции, а чтение всегда сортирует по sequence. Нормализованные `task_preparation_steps` содержат три упорядоченных шага: подготовку инфраструктуры, работу модели и проверку/сохранение результата; каждый хранит статус, времена и ошибку. Потоковые model-output события при чтении адресуются соответствующему шагу, образуя независимый лог. Неуспешный текущий шаг становится `failed`, зависимые queued-шаги — `cancelled`; терминальные шаги назад не переводятся.

Если модель вместо brief возвращает существенный вопрос, сервер сохраняет его в `task_preparation_questions` и переводит ту же попытку в `waiting_for_answer`. Ответ принимается условным `UPDATE ... WHERE answered_at IS NULL`: только первая конкурентная запись меняет строку, повтор возвращает `alreadyAnswered: true` и уже сохранённый ответ. Успешный ответ возвращает попытку в `queued`, после чего сервер продолжает тот же attempt и включает сохранённые пары вопрос/ответ в новый промпт. Пустой ответ отклоняется. Отдельной синхронизации вопроса со связанным чатом в этом контуре нет.

## Внутренние уведомления об уточнении

`GET /api/task-preparation/notifications` возвращает текущему пользователю явный снимок только существенных открытых вопросов попыток в `waiting_for_answer`. Элемент адресуется устойчивым `questionId`, содержит attempt, проект, задачу, отображаемые названия, текст и время вопроса. Поэтому клиент не разбирает лог модели, а повторное чтение или переподключение не создаёт новую идентичность. Ответ или любой переход попытки из ожидания исключает вопрос из снимка.

Закрытие хранится отдельно от подготовки в `task_preparation_notification_dismissals` по паре `(question_id, user_id)` и записывается идемпотентным `POST /api/task-preparation/notifications/:questionId/dismiss`; оно не отвечает на вопрос и не меняет статус рана. Обычный HTTP-снимок не возвращает записи, закрытые текущим пользователем.

Realtime передаёт только адресное событие `task-preparation.notifications.invalidate` с `projectId`, но не содержимое уведомления. Обычный `board.changed` с `NotificationHub` не связан: создание, редактирование и перемещение карточек сами по себе снимок уведомлений не инвалидируют. Сервер публикует инвалидизацию явными доменными операциями, меняющими открытые вопросы или доступ к ним; при удалении участника ему отправляется финальная персональная инвалидизация для очистки, после чего последующие события проекта ему недоступны. `App` загружает полный HTTP-снимок после авторизации, каждого connect/reconnect, возврата вкладки в `visible` и инвалидизации. Близкие сигналы объединяются коротким debounce, одновременно выполняется не более одного GET, а сигнал во время запроса обязательно запускает последующую контрольную синхронизацию. Ошибка фонового GET сохраняет последний успешный снимок. Поэтому пропущенные при разрыве события восстанавливаются после reconnect, а несколько вкладок сходятся к серверному состоянию без polling.

Перед переходом UI перечитывает снимок: актуальный вопрос открывает существующий адресуемый `TaskModal` на маршруте `/projects/:projectId/task/:taskId/preparation`, а исчезнувший или недоступный вопрос оставляет уведомление на месте с доступной ошибкой для повторной попытки.

Визуальные компоненты `ClarificationNotification` и `NotificationContainer` неблокирующие и не получают фокус автоматически; контейнер учитывает мобильные safe area, `dvh`, длинный текст и крупные зоны действий. Их Storybook id — `chatai-clarification-notification` и `chatai-notification-container`; интерактивные сценарии проверяют переход и независимое закрытие.

## DevelopmentReadiness и readiness-гейт

### Current implementation ownership

Preparation prompts, runtime validation and complete-response parsing belong to
`sislex/sislexa-kanban`: `apps/server/src/kanban/module.ts` and
`apps/server/src/kanban/preparation.ts`. Core's `server.ts` only selects remote
or offline Kanban; `apps/server/src/kanbanBridge/proxy.ts` forwards
`/api/task-preparation`. Core's `kanban/boundary.test.ts` explicitly prohibits
embedding the preparation implementation. Historical local implementation paths
below refer to the extracted Kanban repository, not files in this Core checkout.

The SISL-735 companion patch in `docs/patches/SISL-735-kanban.patch` contains
the owner-repository implementation, TC-3/TC-4 regressions and its existing KB
section update. Applying a Core commit does not apply that companion patch to
the separately versioned Kanban service. The patch requires complete JSON for
all providers, checks duplicate decoded keys before constructing the root
object, and rejects null or invented decision links. Only explicitly compatible
field normalization follows full parsing; mandatory and conditional UI
requirements remain enforced.


For schema version 2, `DevelopmentReadiness.knowledgeBase` explicitly declares
`connected` or `absent`; omitted values preserve the legacy `connected` behavior.
An absent KB does not require a knowledge source. The `knowledge_sources` gate
result records that the project has no connected KB, with references to any
available knowledge sources. Available `knowledge` sources always count; for an
absent KB, available `code` sources referencing repository `docs/**` or `README`
files (including README.md) count as well. Connected projects still fail with
`missing_knowledge_source` without an available `knowledge` source. Code research and critical-source availability remain
mandatory regardless of KB configuration. Callers must supply `absent` from the
project configuration; the pure gate does not infer it from missing sources.

CHAT-475 makes the prompt's no-progress-message rule explicit and states that
normalization cannot repair response framing. TC-BRIEF-01/02 in
`apps/server/src/taskPreparation.test.ts` exercise the complete preparation
pipeline and preservation of every canonical requirement with only an absent
optional decision link normalized. TC-BRIEF-03 retains two prose-prefix regression
fixtures and rejects them before normalization; stripping the prefix in the
test fixture leaves its requirements identical. TC-BRIEF-04 in
`kanban/preparationDocumentation.test.ts` checks this existing article against
executable single-object, schemaVersion=2 and idempotent-normalization examples.
Existing strict type/enum and conditional UI-readiness checks remain in force;
no missing fields or ambiguous values are guessed.


CHAT-474 removes contradictory output instructions: research gaps belong in
`sources[].summary` and follow-up work in `scope/testCases`, inside the single
DevelopmentReadiness object; no trailing `kb-gaps` block is requested. A material
clarification remains an intermediate question, never a completed brief. Recovery
explicitly prohibits replacing the brief with a question or guessing missing
requirements, sources or answers. `taskPreparation.test.ts` covers the canonical
response and prompt (`TC-BRIEF-1`), incompatible recovery objects and UI prerequisites
(`TC-BRIEF-NEG-1`), and preservation/idempotence of compatible normalization
(`TC-NORM-1`). Пробелы БЗ при этом остаются внутри единственного объекта: найденное отсутствие описывается в `sources[].summary`, а проверяемая работа по актуализации — в `scope` и `testCases`; отдельный блок `kb-gaps` после JSON запрещён. Объект существенного вопроса является только промежуточным запросом уточнения и не завершает подготовку, а recovery обязан вернуть полный `DevelopmentReadiness`, не додумывая отсутствующие требования или источники. Эти правила закреплены в `apps/server/src/kanban/module.ts` и регрессиях `apps/server/src/taskPreparation.test.ts` (`TC-BRIEF-1`, `TC-BRIEF-NEG-1`, `TC-NORM-1`). Этот дефект prompt не является доказательством причины исторического сбоя onboarding Automated QA.

CHAT-469 links existing strict regressions to T7 (schema, prompt and dependent
UI/coverage requirements), T8 (compatible normalization preserving requirements),
T9 (the supplied prose-prefix defect) and T10 (executable KB examples). The full
response must be one JSON object with unique keys, never extracted from prose.
Only documented compatible field normalization follows parsing; full runtime
validation and the readiness gate remain mandatory. Preparation itself does not
run implementation tests, merge or production checks.

CHAT-472 adds the `Development Brief готов:` prefix regression (`TC-BRIEF-01`) and verifies preservation of columnId, onMoveTask ordering and autonomous workflow requirements during nullable-reference normalization (`TC-BRIEF-02`). `TC-BRIEF-03` checks this existing article against executable parser examples in `apps/server/src/taskPreparation.test.ts`. Complete-response parsing, duplicate-key rejection and the runtime schema remain the existing implementation; no broader coercions were added.

CHAT-468 reuses the strict complete-response parser and existing schema v2
validation. Its TC6 marker covers both supplied prefixed responses
(`Подготовка завершена.` and `Исправленный Development Brief:`); TC7 covers
whole-brief preservation through compatible conversions and repeated parsing;
TC8 covers required UI tests, coverage, exclusion, alternative verification
and required fields. These regressions live in `apps/server/src/taskPreparation.test.ts`.
Normalization runs only after the whole JSON object parses successfully and
does not extract JSON from surrounding prose or manufacture required values.

CHAT-471 verifies the existing strict preparation contract alongside universal search. Coverage markers in `apps/server/src/taskPreparation.test.ts` identify `TC-BRIEF-FORMAT` (complete-object parsing and wrapper rejection) and `TC-BRIEF-NORMALIZATION` (absent decision links, idempotence, compatible flags, references and coverage). `TC-BRIEF-CONTRACT` also covers the required UI scenario and nonempty component coverage in `packages/shared/src/qa.test.ts`. The parser accepts only one JSON object with unique keys; runtime validation still requires numeric `schemaVersion=2`. Compatible normalization does not extract JSON from prose, change source kinds, infer missing requirements or supply missing UI tests. The documentation regression `TC-BRIEF-KB` checks these rules against executable parser examples.


CHAT-466 additionally rejects duplicate JSON member names before any field normalization. Names are compared after JSON string decoding, so an escaped spelling of the same name is also rejected. This prevents last-value-wins parsing from silently discarding requirements, source statuses or decision links. Repeated names in independent objects and JSON-looking text inside string values remain valid. The preparation prompt requires unique member names. `apps/server/src/taskPreparation.test.ts` uses `TC-BRIEF-SCHEMA`, `TC-BRIEF-NORMALIZATION` and `TC-BRIEF-REGRESSION` markers for strict format and dependent UI/component constraints, duplicate-key ambiguity, rejection of both known prefixes, and whole-brief preservation through compatible normalization and a second preparation. The whole-brief comparison checks source status and references, requirement text, IDs and test metadata; server-generated confirmation is verified separately. The focused suite passed 81 tests on the development MacBook.

Расширенный контракт `DevelopmentReadiness` версии 2 находится в `packages/shared/src/qa.ts`. Он описывает цель, границы scope, требования и правила, ошибки, UI impact и состояния, изменения контрактов и данных, проверяемые критерии, тест-кейсы, ограничения, противоречия, вопросы, решения, предположения и исследованные источники. Preparation-run получает отдельный короткоживущий токен БЗ: флаг `coreReadOnly` в `apps/server/src/kb/kbMcp.ts` оставляет ему только `search`, `document` и `topics`, не регистрируя runtime-, пользовательские и операционные инструменты. Токен снимается при вопросе, успешном или терминально неуспешном завершении и отмене CLI.

Репозиторий доступен через read-only remote MCP машины из неизменяемого снимка попытки; рабочая директория берётся из соответствующей записи `project_machines.path`. Для совместимого запуска старого клиента без явного selection сервер выбирает личную машину проекта по умолчанию, машину проекта по умолчанию либо первую разрешённую машину с непустым `path`. Если подходящей машины нет, CLI запускается с `executionDisabled`, а prompt и лог получают конкретную диагностику; offline-машина также явно отмечается, но инструменту оставлено вернуть точную ошибку соединения. До формирования снимка модель обязана найти и прочитать тематический раздел БЗ, затем через `readOnlyRemote` найти и прочитать релевантные контракты, типы, клиентские компоненты и тесты. Встроенный Bash CLI отключён, MCP-мост работает с `ro=1`, а prompt разрешает чтение и поиск только в рабочей директории проекта и `docs/kb`, ограничивает Bash командами `ls`, `find`, `git status/log/diff`, исследование — 12 вызовами инструментов, 8 файлами, 24 000 символов полезных выдержек и 120 секундами на вызов; edit, deploy, package managers, сборки, тесты и изменения процессов, данных или окружения запрещены.

В `sources` перечисляются только фактически прочитанные источники с точными `refs`, статусом `available`, `absent` или `unavailable` и диагностикой. Schema v2 requires an available `code` source. It also requires an available `knowledge` source unless `knowledgeBase: 'absent'` is explicit; unavailable critical sources fail independently. При расхождении источником истины служит код, а закрытое расхождение фиксируется в `decisions`. Вопрос пользователю допустим только после исследования при недоступности критичного источника, существенном противоречии требований или необходимости продуктового решения; запрашивать доступ к уже настроенной машине или репозиторию prompt запрещает. Неполнота БЗ на этом read-only этапе только фиксируется как пробел для последующей безопасной актуализации, сама подготовка документы не меняет.

CHAT-470 adds coverage links TC-BRIEF-1, TC-BRIEF-2 and TC-BRIEF-KB-1 to the existing strict-output and schema regressions. The KB consistency test executes the documented nullable-link normalization and rejects both reported textual prefixes. No prose extraction or additional coercion was introduced.

`canConfirmDevelopmentReadiness` проверяет обязательные поля, форму предусловие–действие–наблюдаемый результат у критериев, полноту обязательных тест-кейсов, обоснование ручной проверки, Storybook-покрытие либо исключение для UI, отсутствие открытых существенных вопросов и противоречий, допустимость предположений и доступность критичных источников. Для каждого `affectedComponent` prompt требует непустой объект `coverage`; если `storybookStoryId=null`, дополнительно обязательны конкретные непустые `exclusionReason` и `alternativeVerification`, а `coverage` перечисляет существующие и требуемые альтернативные проверки. Readiness- и Component QA-гейты отклоняют отсутствующий или пустой coverage также для явного Storybook-исключения. Prompt требует ровно один JSON-объект `schemaVersion=2` без Markdown-ограды и служебного текста. `preparationEnvelope` (`apps/server/src/kanban/preparation.ts`) only trims surrounding whitespace; `preparationJsonObject` parses the entire response. CHAT-476 removes the previously accepted prefixes `Подготовка завершена.` and `Исправленный Development Brief:` and Markdown fences. Every prefix, suffix, fence, array wrapper, duplicate key and sequence of objects is rejected before field normalization. TC-09 covers prompt and schema constraints, TC-10 covers compatible normalization, and TC-11 exercises the production entry point with the original prose-prefix defect. No text outside the object is silently discarded. Поэтому требование после закрывающей скобки нельзя молча потерять: произвольный вводный или завершающий текст, несколько объектов, обёртка-массив и повреждённый первый объект отклоняются, и parser не ищет следующий подходящий кандидат. После полного разбора он удаляет лишь совместимое отсутствие необязательной ссылки `decisions[].questionId=null`; дальнейшая строгая schema/runtime-проверка остаётся обязательной. Остальные допустимые `null` и все содержательные требования сохраняются без изменений, после чего нормализованный результат проходит строгий валидатор и readiness-гейт. Регрессии покрывают обрамление, кавычки и скобки внутри строк, неоднозначность, повреждённый JSON, обработку `null`, несовместимые поля, сохранность данных и идемпотентность. Затем сервер проверяет runtime-форму JSON: строковые, boolean и массивные поля, вложенные test cases, UI-компоненты, критерии, вопросы, решения, предположения и источники. Строковые списки `scope`, `outOfScope`, `businessRules`, `errorsAndEdgeCases`, `uiStates`, `contractChanges`, `dataChanges`, `constraints` и `contradictions` канонически хранят непустые строки. До строгой проверки parser нормализует только однозначные совместимые представления: непустую строку такого поля — в одноэлементный `string[]`, строковые `"true"`/`"false"` — в boolean для поддерживаемых флагов, одиночный непустой `sources[].refs` — в `string[]`, регистр и внешние пробелы канонического статуса источника — в `available|absent|unavailable`, а массив непустых строк в `affectedComponents[].coverage` — в `{ required: [...] }`. `schemaVersion` является версией контракта и должен уже быть числом `2`: строка `"2"` не приводится. Объектные элементы строковых списков, включая прежнюю форму `{ id, text }`, и алиасы `knowledge_base`, `knowledge-base`, `knowledge-base-gap`, `code-search` для `sources[].kind` отклоняются, поскольку такое преобразование меняло бы смысл контракта. Допустимые `sources[].kind` перечислены в `apps/server/src/kanban/module.ts`, а `refs` после нормализации канонически остаётся `string[]`. Ошибка структуры содержит точные пути несовместимых полей (например, `businessRules[0]`) и передаётся в единственный repair-ход; частично невалидный brief не сохраняется. `developmentReadinessGateResults` группирует причины в именованные pass/fail проверки.


Успешное завершение очищает все строковые значения снимка, добавляет `confirmation` с attemptId, сохраняет brief и результаты гейтов, обновляет описание и критерии задачи, создаёт структурированные критерии проверки и атомарно переносит карточку в `ready`. `confirmedDevelopmentReadiness` возвращает для development-рана только подтверждённый снимок той же попытки со всеми pass-гейтами. Он целиком добавляется в промпт как авторитетный scope, который нельзя расширять.

## Хранение, очистка и экспорт

Попытки, события, вопросы, первый ответ, brief и результаты гейтов находятся в SQLite и доступны после рестарта. Свободный текст логов, вопросов, ответов, ошибок и экспорта проходит через `redactPreparationText`; снимок перед сохранением рекурсивно очищает строковые значения. Редактор закрывает типовые Authorization/cookie/token/password/API-key, приватные ключи и известные форматы токенов, но структурированные `data` событий отдельным allowlist не фильтруются.

REST выдаёт историю задачи и выбранную попытку, атомарно принимает ответ, отменяет/повторяет и экспортирует сохранённое состояние. JSON-экспорт версии 1 содержит метаданные, события, вопросы, readiness и гейты. Markdown/TXT содержит метаданные, хронологию, вопросы и ответы, гейты и brief; имя строит `preparationExportFilename`. Web-мост скачивает JSON или Markdown как Blob. Вкладка подготовки показывает snapshot машины/LLM, общий статус и текущую фазу, а шаги рендерит переиспользуемый `PreparationRunSteps` из development-компонента `RunFeed.tsx`: заголовок шага содержит статус и длительность, лог каждого шага раскрывается отдельно. При открытии активной вкладки UI один раз читает сохранённую историю, затем адресное `preparation.run.updated` запускает склеенный refetch только для своей задачи. Одновременно выполняется не более одного GET с максимум одним trailing-запросом; reconnect даёт одну контрольную синхронизацию. При скрытии вкладка размонтируется и полностью прекращает сетевую активность. Сортировка по sequence и стабильный eventId дают воспроизводимый replay после повторного открытия без визуальных дублей.
