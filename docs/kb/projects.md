---
updated: 2026-12-25
checked: a7cbda58d
title: Проекты и канбан-доска


areas:
  - apps/server/src/github
  - packages/shared/src/projects.ts
  - packages/shared/src/projectTypes.ts
  - packages/shared/src/qa.ts
  - apps/server/src/kanban
  - apps/server/src/kanbanBridge
  - apps/server/src/db/repos/tasks.ts
  - apps/server/src/db/schema.ts
  - apps/server/src/db/database.ts
  - packages/shared/src/widgetAssistant.ts
  - packages/shared/src/ipc.ts
  - apps/server/src/prompt/projectContext.ts
  - apps/server/src/routes/rest.conversationProject.test.ts
  - packages/shared/src/llm.ts
  - packages/shared/src/prompt.ts
  - packages/shared/src/types.ts
  - owner-repo
---

# Проекты и канбан-доска

[Skill submissions](protocol.md#skill-proposals-and-moderation) require a
personal source owned by the caller. Project membership cannot authorize
submission. Project-bound Lab experiments cannot supply verification evidence.

## Studio project rules

A project member can search project rules by supplying that project's ID.
The server checks active membership on each request. Only project owners
can edit those rules or publish their own personal revision into the project.
The published copy has its own ID and starts at version one. Joining a
project does not grant access to another member's personal preferences.

## Studio additions in shared Core areas

The shared database/turn/REST paths now persist Studio stages, snapshots and
builtin revisions; project workflow ownership stays with Kanban. Conversation
context can carry a granted shared mode, and its selection and version are
validated before application. Laboratory turns use their isolated workspace
rather than synchronizing a real project's base branch. Shared IPC no longer
exports make:commentAdd; the remaining comment update/remove contracts are
separate. See [Studio contracts](protocol.md#studio-http-contracts).

## Make GitHub repository bindings

For a user stand, `merge_dev` accepts an optional `projectRef`. Core verifies
ownership and matches the saved owner and repository name to the stand origin.
Without a binding reference the PR uses the user's own GitHub credentials.
The machine's origin alone cannot select an App installation credential.

`projectRef` for Make is the owned Make conversation ID. `db.github` stores its
repository metadata and encrypted token override in `github_make_projects`, with
audit in `github_make_audit`; legacy Core project bindings retain their original
tables. `GithubService` admits the Make conversation owner or the legacy project
owner. Git relay additionally requires `db.machines.canWriteAgent`, using the
conversation's optional project binding for machine policy. Deletion cascades the
credential binding and clears the audit foreign key while retaining repository names.
Creation quotas include both audit tables. App installation tokens are cached by
installation, repository and permissions inside GithubService; this does not add
persistent project credentials or bypass repository ownership and machine write
checks. Repeated git commands for the same repository reuse that scoped token
until its five-minute expiry margin. See [token refresh](protocol.md#github).
For an already enabled workflow-built Pages site, publishing dispatches `pages.yml`
on the repository default branch and reports `building`. Repository-scoped App
tokens request `actions: write` for that dispatch (`GithubService.pages`).

`makeRepositoryConversation` allocates an empty Make conversation idempotently
through the existing draft-request ledger, without a synthetic first message or
a new Core/Kanban project. Missing optional Make GitHub RPC methods return
HTTP 409 `github_unavailable`.
See [GitHub access](data-auth.md#github-access).

For Make project-mode callers, the earlier requirement to allocate a Core project
before GitHub creation is obsolete: use the returned conversationId directly.
The allocator only creates the conversation; it does not bind a machine, workdir
or stand. Those are separate Make operations. Sources:
`apps/server/src/db/repos/chat.ts` and `apps/server/src/makeBridge/localCore.ts`.
Without a linked project, Git authorization passes null as the sharing scope to
`canWriteAgent`, not the conversation ID. A repository binding alone does not grant
machine access: `githubGitRun` first resolves the owned repository, then checks
write permission and agent availability before issuing credentials. Read-only
machine access is insufficient (`machine_forbidden`).

## Model API stand conversations

Queue restoration includes every conversation with queued or failed turns through
`ChatRepo.listTurnQueueConversationIds`, including Kanban and Make scopes.
Chat also separates instructions from conversation text when a file-only grant
is active. The grant keeps workspace mode off, so neither project/task context
nor Kanban tools accompany file reads, writes or image generation. Make and
delegated turns are excluded from this grant.

A model API consumer disables workspace context assembly in `turns.ts` when
transit is unavailable or `chatTextOnly` is enabled, including project/task context
and Kanban MCP. Available transit with text-only disabled preserves the consumer's
own workspace policy.
Project bindings and board APIs remain stored and available independently.
See [stand restrictions](features/kanban-assistant.md#model-api-stand-restriction).

## Project conversation modes

A shared mode granted to a project is available through membership. Applying it
via conversation context configuration checks the conversation owner's access
and the supplied mode version. Project membership leaves the author's private
Studio copies, archive and comparison policies under the author's control.
See [shared modes](data-auth.md#shared-modes).

## Project conversation files

In `turns.ts`, isolated lab turns and stand turns skip the
`ensureProjectMainCurrent` step for the project's main checkout.

Project and task conversations share the `projects/<projectId>/chats/<conversationId>`
layout for new default machine bindings and Storage files. Task workspaces
keep their own directory structure. See [shared paths](shared.md#filestorage-contract).

## Project synchronization during isolated turns

In `apps/server/src/turns.ts`, an active `labEffects(conversationId)` skips
`ensureProjectMainCurrent`. This keeps laboratory turns from synchronizing the
shared project checkout. Stand, Make and task workspace turns also skip this
preflight.

## Kanban implementation ownership

`sislex/sislexa-kanban` owns task preparation, board workflow, CI/QA, merge,
release, autopilot and preview execution. Core supports remote/off Kanban only.
`apps/server/src/kanban/boundary.test.ts` prohibits local manager/route copies.
Core retains public Shared contracts, SQL schema, the repository methods still
used by Core and the `kanban/core.ts` and `kanban/service.ts` ports. Kanban-only
workflow writers for preparation, QA, merge and autopilot have been removed
from the Core repositories; `apps/server/src/db/repos/qa.ts` now keeps an empty
`QaRepo` domain class solely for table ownership. Fixture-only writers live in
`apps/server/src/test/seed.ts`; its shared context waits for database readiness
and enters the same port lane on SQLite and Postgres. `kanbanBridge/proxy.ts` forwards
project/task APIs after Core authorization; specific Core routes still take
precedence over the wildcard proxy. The remote bridge receives board, run,
preparation, QA, repository, release and notification events for Core sessions.

In this topic and linked feature topics, historical `apps/server/src/ci`,
`merge`, `preview`, `orchestration`, `releases`, `kanban/module.ts` and task-route
paths describe the extracted Kanban implementation. `packages/ui` paths belong
to `sislexa-core-ui`; Agent and LLM Runner source paths belong to their owners.
Detailed migration notes are retained until owner KB coverage is available;
Core freshness verifies Core contracts and integration, not every owner release.
`VC_KANBAN_BACKGROUND` controls Kanban's run restoration and related background
timers; disabling it does not skip database initialization,
`projectKnowledge.reconcile()`, or handlers for explicit requests. Owner document
identifiers are listed in [modules.md](modules.md). The identifier
`kanban:README.md` is not a path in the Core checkout: it resolves to the indexed
`docs/kb/README.md` of the registered `sislex/sislexa-kanban` module. Inspect the
module status and indexed SHA through the KB module API when that document is not
returned; do not search for a local `kanban:README.md` file or infer that Kanban
implementation moved back into Core.

## Operator assistant model

For conversations using operator mode, `turns.ts` checks
`conversationOperatorAllowed` before execution. Shared mode availability
includes current project memberships through `sharedModeViewer`.
The owner-only request comparison can report `access_revoked` for a missing
mode source when the linked mode still exists but is no longer shared.

In project conversations, `turns.ts` applies the shared 90-second preparation
budget to project model settings, engine resolution and project and task context
reads. A timeout ends the chat turn before dispatch.

Project detail and update contracts accept optional `operatorAssistantModel`.
`OperatorAssistantModel` selects `source: 'run' | 'custom'`, optional
`provider: 'claude' | 'codex'`, `model`, `llmEngineId: string | null`, and
`execution: OperatorAssistantExecution` (`mcp_only | unrestricted`).
`DEFAULT_OPERATOR_ASSISTANT_MODEL` inherits the run model with `mcp_only` execution.
`normalizeOperatorAssistantModel` returns a fresh default for malformed input,
unknown sources, or custom selections without a valid provider and nonempty model.
Custom model names are trimmed and truncated to 200 characters; malformed engine
IDs are omitted. Missing or unknown execution selects `mcp_only`. Run selections
discard custom provider, model and engine fields. Normalization does not mutate input.
Persistence and execution remain owned by external Kanban and LLM Runner;
this contract alone does not commission the operator.

## Operator assistant limits

Project detail and update contracts accept optional `operatorAssistant`
(`off | answers | full`, absent means `off`) and partial
`operatorAssistantLimits`. `OPERATOR_ACTIONS_BY_MODE` permits no actions in
`off`, only `answer`, `comment`, `escalate` in `answers`, and all seven
`OperatorActionKind` actions in `full`.

| Limit | Default | Inclusive range |
| --- | --- | --- |
| `actionsPerCardPerDay` | 3 | 0–50 |
| `stepRetries` | 1 | 0–5 |
| `discardRetries` | 1 | 0–5 |
| `developmentRestarts` | 1 | 0–5 |
| `answersPerRun` | 3 | 0–20 |

`DEFAULT_OPERATOR_ASSISTANT_LIMITS.disabledActions` is empty.
`OPERATOR_ASSISTANT_LIMIT_RANGES` exports numeric `{ min, max }` bounds.
`normalizeOperatorAssistantLimits(value)` fills missing or malformed values
with defaults, truncates finite numbers to integers and clamps them to these
bounds (zero is preserved). It does not coerce strings or booleans; non-finite
numbers use defaults. Unknown disabled actions are dropped; recognized actions
are deduplicated in the full mode table order. The result and its action array
are fresh and the input is unchanged.

Core owns only the contract and pure normalization. The external Kanban service
owns persistence, enforcement and operator execution; adding these fields does
not commission an operator. `apps/server/src/kanban/boundary.test.ts` guards this
ownership boundary.

## Execution engine contract

`ExecutionEngine` is `'board' | 'worker'`. `ProjectDetail` and the project update
contract expose optional `executionEngine`; `Task.executionEngine` additionally
accepts `null` to inherit the project engine. The external board owns persistence,
engine selection and execution. Core exposes these contracts and forwards card
actions through the integration ingress; no worker or board orchestration is
implemented in Core. See the integration action contract in `protocol.md`.

## Enabled project QA stages

`ProjectDetail` (through `ProjectSummary`) and the project update contract expose
optional `qaStages: QaStage[]` next to `automatedQaMode`. `QA_STAGES` defines the
pipeline order: `component_qa`, `integration_tests`, `automated_qa`, `manual_qa`.
`DEFAULT_QA_STAGES` is empty. `normalizeQaStages(value)` returns an empty array
for non-array input; for arrays it drops unknown values and duplicates and
returns the selected stages in pipeline order without mutating the input.

The external board service owns persistence and routing. An empty stage list
means development goes straight to `awaiting_merge`; columns of disabled stages
are hidden. Core supplies the shared contract and normalization only; the board
cluster remains outside Core, as enforced by `apps/server/src/kanban/boundary.test.ts`.

## Subproject board selection (board-subproject-view-v1 B01)

The shared project summary now carries nullable `parentProjectId` and required
`subprojectCount`; full `ProjectDetail` / `Project` inherits these fields.
The update contract accepts a parent ID or null to detach, while omission
preserves the current parent. Subproject listings use
`ProjectSubprojectSummary { id, name, role }` and
`GET /api/projects/:id/subprojects`.

Board and status requests accept the same `projects` ID list: the board's
project itself and/or its subprojects. `Board.projects` identifies the included
projects, even when they have no tasks. Task source ownership and `columnId`
stay unchanged; `displayColumnId` optionally supplies a requested-board column.

`subprojectColumnFor(semanticType, columns)` returns the first semantic match,
including a hidden matching column. If no match exists it returns the first
visible column in supplied board order; it returns undefined for an empty list
or an all-hidden list without a match. It does not reorder or mutate columns.
The caller owns board ordering and handling the absence of a display column.
REST query serialization and the helper have focused shared tests.
Server/UI rollout remains separate from these shared contracts.

### Merge target persistence

Core `CiRepo.startMergeRun` snapshots `ci_base_branch || 'main'` into
`merge_runs.target_branch`. Creation, reads and lists return that stored value;
the shared `MergeRun.targetBranch` contract accepts a string. Reusing an active
run preserves its original target after project settings change. Empty or
omitted settings retain `main`; historical rows are not rewritten.

Execution belongs to `sislex/sislexa-kanban`, and the settings and merge UI
belong to `sislex/sislexa-core-ui`. The SISL-736 owner changes use the saved target for readiness, fetch, merge,
push reconciliation and publication. Task branches use the configured remote
base; an absent remote target fails rather than falling back to main.
Promotion from dev to main remains a separate step. The three owner commits
must be delivered together; changing project settings is an operator action.

Module details: `kanban:README.md`
Module details: `core-ui:README.md`

Отдельный режим web-клиента: пользователь ведёт **проекты**, внутри проекта —
канбан-доска задач. Первая многопользовательская сущность в проекте (в отличие от
разговоров/машин, которые принадлежат одному владельцу).

## Tenant ownership

Every project belongs to one Identity tenant through `projects.tenant_id`, with
`projects.tenant_kind` preserving whether ownership is personal or team based.
New projects use the active request tenant, so the same UI creates either personal
or team work depending on the workspace selected in My Account. Team project
lists, detail routes, quota checks, all nested `/api/projects/:id/*` routes and
their live WebSocket commands require the matching selected team. Explicitly
shared personal projects remain available to their project members while a
personal workspace is selected; selecting a team hides all personal projects.
A mismatch is reported as 404 to avoid confirming another workspace's resource
IDs.

`PUT /api/projects/:id/tenant` is the explicit transfer boundary. It requires the
caller's project owner role and owner/admin authority in the destination tenant.
The project and its project-bound conversations move together in one SQL
transaction. Standalone conversations stay in their original tenant. Tenant
membership does not replace `project_members`: teams can contain private subsets
of projects, and project invitations continue to grant explicit project roles.
Legacy rows are assigned to the creator's personal tenant at startup before they
can be listed.

## Квота собственных проектов

Для ролей `developer`/`tester`/`observer` действует квота на проекты, где пользователь состоит владельцем. Удаление собственного проекта освобождает место. Роль `admin` не ограничивается. Значение по умолчанию задаёт `DEFAULT_OWNED_PROJECT_LIMIT = 5` в `packages/shared/src/projects.ts`. Настройка хранится в `app_config` под ключом `projects.ownedLimit`.

Core проксирует маршруты проектов в Kanban (`apps/server/src/kanbanBridge/proxy.ts`). Обработчик `POST /api/projects` и тесты маршрутов находятся в репозитории `sislexa-kanban` в `apps/server/src/routes/projects.ts` и `projects.test.ts`. При исчерпании квоты создание возвращает `409`. `GET /api/projects/quota` возвращает `{ owned, limit, unlimited }`.

В Core администратор читает и меняет `ownedProjectLimit` через `GET/PUT /api/admin/signup` (`apps/server/src/routes/admin.ts`). Сервер принимает целые числа от 1 до 1000 включительно и сохраняет настройку через `db.settings.setAppConfig`. Тест `apps/server/src/routes/rest.admin.test.ts` проверяет обе границы и сохранение последней допустимой квоты после отклонения 0, дробного значения и 1001 с кодом `400`.

Квота проектов дополняет, но не заменяет защиту рассылки приглашений: `apps/server/src/routes/invitations.ts` отдельно ограничивает создание приглашений скользящим окном до 20 в час на пользователя и 40 в час на IP; превышение отвечает `429`.

## Типы проектов

Тип проекта — **узел дерева с наследованием**, а не enum: пользователь выбирает
тип («Разработка ПО») и подтип («Веб-приложение»), может завести свой узел под
любым видимым и отправить его на утверждение администратору. Контракт —
`packages/shared/src/projectTypes.ts`, таблицы `project_types` и
`project_type_review_audit`, ссылка у проекта — `projects.project_type_id`
(`ProjectSummary.typeId` + разрешённая `typeChain`).

**У узла две части, и живут они по-разному.** *Возможности* (`git`, `machines`,
`ci`, `qa`, `releases`, `preview`) — политика: читаются живьём, поэтому правка
типа немедленно меняет доступные разделы у всех его проектов. *Заготовки*
(колонки доски, теги, навыки, CI/git-настройки) — снимок: копируются в проект
один раз при создании, иначе правка типа задним числом перекроила бы работающие
доски. Разрешение обеих частей — фолд от корня к листу (`resolveProjectTypeFeatures`,
`resolveProjectTypeDefaults`); **массивы при слиянии заменяются целиком**, иначе
подтип не смог бы сократить набор родителя. Явный `null` сохраняется, `undefined`
не затирает родителя.

Встроенное дерево состоит из шести узлов. У корня `type-software`
«Разработка ПО» включены все возможности; его дети — «Веб-приложение», «Бэкенд»,
«Мобильное приложение» и «Библиотека». Веб-подтип задаёт тег `web`, а три новых
подтипа имеют собственные шаблоны колонок, технологий, навыков по уровням задач и
CI-настроек; точные значения находятся в `BUILTIN_PROJECT_TYPES` в
`packages/shared/src/projectTypes.ts`. Все дети наследуют возможности корня,
кроме «Библиотеки», которая явно выключает `preview`, сохраняя CI и остальные
возможности. Второй корень — `type-general` «Общий проект»: все возможности
выключены, доска состоит из пяти нейтральных колонок.

Встроенные узлы сеются идемпотентно при открытии базы: конфликт обновляет только
строку, уже помеченную `builtin`, поэтому пользовательский узел не перезаписывается.
Шаблон типа применяется только при создании проекта; в частности, добавление новых
встроенных подтипов и смена типа существующего проекта не перекраивают его доску.
У «Бэкенда» и «Мобильного приложения» шаблон содержит полный конвейер из 13 колонок,
у «Библиотеки» — сокращённый из 10.

**Статусы личного узла:** `private` → `pending` → `published` | `rejected`,
решения пишутся в `project_type_review_audit`. Правила, которые легко нарушить:
каталог выбора фильтруется, а **тип проекта — нет** (участник обязан видеть имя
цепочки и возможности, даже если узел личный у владельца); публиковать можно
только узел, у которого весь путь до корня опубликован или встроен; опубликованный
узел автор больше не правит — только админ, а отозвать публикацию нельзя, пока на
типе есть чужие проекты; родителем личного узла может быть только видимый автору
узел; глубина ≤ `MAX_PROJECT_TYPE_DEPTH`, цикл при смене родителя отклоняется;
удаление узла с детьми или проектами запрещено (`ON DELETE RESTRICT` + понятный
409, а не каскад).

**Отказ гейта переводится в транспорте.** Сервер отвечает
`409 { error: 'feature_unavailable', feature }`; `createHttpApi` превращает это в
человеческий текст через `featureUnavailableMessage` из shared — один раз, а не на
каждом экране. Сырой код в тосте ничего не объяснял и подталкивал повторить
бесполезное действие, хотя чинится это сменой типа проекта.

**Гейт возможностей стоит на сервере, а не только в UI.**
`projectFeatureForRequest` (`apps/server/src/users/auth.ts`) сопоставляет URL
подсистеме, и глобальный auth-hook отвечает `409 feature_unavailable` на запрос в
выключенную подсистему. Гейтятся только адреса с проектом в пути; URL вида
`/api/ci/runs/:id/retry` намеренно пропущены — их создание перекрыто выше, а
`projectId` там взять неоткуда. Карта закреплена таблицей в
`apps/server/src/users/auth.permissions.test.ts`.

**Ловушка миграции, на которой это уже ломалось:** канонизация системных колонок
workflow в `migrate()` дописывала конвейер разработки *всем* проектам, поэтому
короткая доска «Общего проекта» не переживала перезапуск сервера. Теперь
обязательный набор колонок берётся из заготовок типа, а посев дерева типов и
простановка `project_type_id` выполняются **до** канонизации — иначе она не знает
типа. Порядок в `migrate()` менять нельзя. Отдельно: `ALTER TABLE projects` с
`REFERENCES` в SQLite допустим только при `DEFAULT NULL` (foreign_keys включены),
поэтому колонка nullable.

**«Сохранить проект как подтип»** (`deriveProjectType`, `POST /api/projects/:id/derive-type`,
кнопка на вкладке «Общее») снимает с проекта копию и заводит из неё узел под его
текущим типом. Возможности снимаются **эффективные** и записываются явными
переопределениями — иначе слепок зависел бы от того, что потом сделают с
родителем. Заготовки берутся из самого проекта: видимые колонки доски с именами,
теги, навыки по типам элементов, git/CI-настройки. Новый узел всегда `private`.

Порядок узлов во всех списках задаёт одна функция
`compareProjectTypes` из shared — встроенные впереди и в порядке объявления,
остальные по имени; без общего правила выбор при создании и каталог показывали бы
разный порядок.

Каталог отдаёт `usageCount` — сколько проектов используют узел; кнопка
удаления заблокирована с объяснением, а не отказом после нажатия.

**Участник добавляется только приглашением.** `onAddMember` убран из
`ProjectSettings`; REST-роут `POST /api/projects/:id/members` остался для
админских сценариев и тестов, но в интерфейсе пути к нему нет. После отправки
владелец видит тостом, ушло ли письмо: приглашённый по логину письма не получает,
и без этого непонятно, почему он молчит.

**Ссылка приглашения отдаётся владельцу ровно в ответ на создание и повторную
отправку** (`link` в результате канала), а в списке ожидающих её нет: она не
должна лежать в общих выдачах. Нужна затем, что приглашённому по логину письмо не
приходит вовсе — передать приглашение иначе нечем; интерфейс предлагает
скопировать ссылку действием тоста. В списке видно, кто пригласил: у проекта может
быть несколько владельцев.

## Дизайн из Make в карточке

Карточка связывается с макетом, собранным в Make: одна логическая связь на
Make-проект хранится в `task_designs`; актуальный контракт и совместимые формы
обратной панели определены в `packages/shared/src/projects.ts`. Отдельная таблица,
а не JSON-колонка в `tasks`, нужна для обратного запроса панели Make («какие
карточки ссылаются на этот проект или файл»).

**Задача из Make-чата связывается с макетом автоматически.** `tasks:create` и
`tasks:createFromProposalInPreparation` принимают `sourceConversationId`; если
это Make-чат того же проекта, сервер сам создаёт whole_project-связь
(`tryLinkMakeDesign` в `routes/projects.ts`, ошибки глотаются: обычный чат или
чужой Make — штатный случай). Без связи подготовка и разработка не получают
инструменты `make_*`, и модель блокирует подготовку вопросом «критичный
источник истины недоступен» про опубликованный URL — так было с CHAT-391.
Связь создаётся **до** запуска подготовки: makeSources собираются при старте
рана.

**Связь адресует живой Make-проект, а не снимок.** Дизайн правится дальше, и
карточка обязана показывать текущее состояние экрана. Целевой контракт одной
логической связи хранит явный `mode` (`whole_project` или `files`) и
детерминированный `paths_json`; legacy-`path` остаётся для совместимости обратной
панели. Файловый режим требует непустой набор канонических относительных путей,
дедуплицирует и сортирует их, а режим всего проекта несовместим с отдельными
путями. Старые пустые `path` мигрируют в `whole_project`, непустые — в `files`.

**Новый источник выбирается только из собственных Make-проектов пользователя,
привязанных к тому же обычному проекту** (`projects:designSources` →
`GET /api/projects/:id/design-sources`). После проверки членства SQL одновременно
фильтрует `project_id`, `assistant_kind=make` и `conversations.user_id=uid(req)`,
возвращает полный список по `updated_at DESC`; owner с клиента не принимается.
`linkTaskDesign` повторяет проверку владельца, а REST-маршрут выполняет её до
чтения файлов Make, поэтому известный `conversationId` не обходит список и не
раскрывает файлы чужого источника.

Это ограничение относится к созданию и замене связи. Уже сохранённые
`task_designs`, в том числе исторические связи с Make-проектом другого владельца,
продолжают возвращаться участникам карточки и использоваться task-run. Сам
привязанный Make-проект по-прежнему доступен участникам обычного проекта на чтение:
`VoiceChatDb.isMakeProjectViewer` пускает участника в `access(…, 'viewer')`
роутов Make, включая `GET /api/preview/make/:id/*`.

`TaskDesignLink` также сохраняет `createdBy` и метаданные живого Make-проекта.

**Дизайн уходит модели.** `designPromptLines` (shared) перечисляет явный режим,
точные пути и имя read-only Make MCP-источника без preview URL; строки добавляют и ход чата
(`turns.ts`, блок «Контекст задачи»), и промпт CI-рана (`ci/modelHooks.ts`,
`taskPrompt`). Одна функция на оба места — контекст проекта уже разъезжался, когда
его собирали двумя копиями. Поэтому же `designs` подкладывает и `getTaskDetail`, и
`getCiTask`; в снапшоте доски и в ответах create/update поля нет.

**Task-run читает живые файлы всех связанных Make-проектов через независимые read-only MCP-источники.** `taskMakeSources` в `packages/shared/src/projects.ts` сортирует логические связи по `conversationId`, пути — лексикографически, а источникам даёт детерминированные имена `make_design_N`. `buildTaskMakeSources` выпускает общий краткоживущий непрозрачный scope и кладёт отдельные endpoint'ы с `mode` и точным `paths` в `LlmRequest.makeSources`; его вызывают task-chat, preparation-run и модельные ходы CI даже без выбранной машины. В файловом режиме `make_list_files` показывает только сохранённые пути, а `make_read_file` отклоняет любой невыбранный путь. Удалённый файл остаётся в связи и диагностируется с названием/id Make-проекта и путём, не мешая читать остальные.

**Scope не заменяет проверку доступа снимком на момент выпуска.** На каждом MCP-запросе `makeMcp` проверяет срок scope, источник в нём, актуальную задачу и точное совпадение сохранённых `mode`/`paths`, принадлежность Make-разговора тому же проекту и право пользователя читать его. Scoped-сервер регистрирует только `make_list_files` и `make_read_file`; CLI Claude явно добавляет в allow-list только эти инструменты каждого именованного источника, а Codex регистрирует каждый endpoint отдельно и получает ту же read-only инструкцию. Обычный Make-ассистент использует отдельный `makeMcpUrl` без task scope и сохраняет инструменты записи.

**Контекст проекта для промпта строит один билдер** —
`apps/server/src/projects/promptContext.ts`. Его зовут и ход модели (`turns.ts`),
и панель «что ушло модели» (`routes/rest.ts`). Пока это были две копии, они
разъехались: панель показывала контекст без типа проекта, хотя модель его уже
получала, — то есть врала пользователю. Тот же контекст (с типом) уходит
ассистенту виджета доски.

**Подготовка Development Brief сохраняет фактическую доступность источников.** Валидатор в `apps/server/src/kanban/module.ts` принимает только единственный JSON-объект с числовым `schemaVersion=2` и нормализует лишь однозначные совместимые представления; полный перечень и причины отказа описаны в [интерактивной подготовке задачи](features/task-preparation.md). Неизвестные `kind` и статусы остаются ошибкой, а `absent`/`unavailable` никогда не подменяются на `available`. Источник, который нужен лишь на этапе визуальной реализации или приёмки, остаётся некритичным и не блокирует подтверждение готовности; его проверка должна оставаться в scope и тест-кейсах. Это поведение закреплено в `apps/server/src/taskPreparation.test.ts` и `packages/shared/src/qa.test.ts`.

**Тип проекта уходит в промпт модели** (`apps/server/src/turns.ts`): ярлык
цепочки и список включённых подсистем. Без него модель предлагала запускать CI и
собирать релизы в проекте, где они выключены, и получала 409 вместо результата.

**Приглашения приходят живьём** — WS-кадр `invitations.invalidate` (без
`projectId`, он адресный). Отдельный кадр, а не общий канал уведомлений проекта:
тот проверяет членство, а приглашённый ещё не участник и был бы отсечён. Сервер
шлёт его в `apps/server/src/session.ts` вместе с адресной инвалидацией
уведомлений; клиент по нему перечитывает свои приглашения.

**Удаление пользователя закрывает его живые приглашения** (`deleteUserData`) — и
адресованные по логину, и по подтверждённому адресу. Иначе при повторной
регистрации того же логина они снова к нему привязывались бы.

## Project memory publication

Core checks the owner's current project membership both when granting
[transfer consent](protocol.md#user-memory-rest-api) and when publishing
the selected revision. Members can receive the project copy in context
without access to the owner's private fact or consent. Revocation removes
the copy and its descendants from selection and flags it for review.

## Приглашения участников

Участник не добавляется молча: владелец приглашает по логину или адресу, уходит
письмо, приглашённый подтверждает вступление сам. Таблица `project_invitations`
(токен — sha256, статусы `pending|accepted|declined|revoked`, частичные уникальные
индексы держат ровно одно живое приглашение на адресата), роуты —
`apps/server/src/routes/invitations.ts`.

**Роуты делятся на два семейства, и это не стилистика.** Управление со стороны
проекта (`/api/projects/:id/invitations…`) гейтит глобальный auth-hook проектным
владельцем. Приём и отклонение живут **вне** этого префикса
(`/api/invitations/:tokenOrId/accept|decline`): адресат ещё не участник, и
owner-гейт срезал бы его на входе. Публичный превью — `/api/session/invitation/:token`,
внутри префикса, который `isPublic` пускает целиком; отдаёт только имя проекта,
логин пригласившего, роль и срок, под rate-limit по IP.

**Принять может только адресат** — по `invited_username` либо по совпадению
подтверждённого `users.email`. Иначе утёкшая ссылка пускала бы в проект любого.
Параметр роута — токен из письма **либо id приглашения** из списка в интерфейсе:
приглашённому по логину письма нет вовсе, и id — его единственный способ
ответить; id не секрет, доступ всё равно решает проверка адресата. The raw token is returned only in the newly issued link (creation or resend)
and in email; owner invitation lists do not contain the token or link.

Invitation creation accepts optional `ttlDays` (integer, 1–30; default 7).
Resending rotates the
token and restarts the original lifetime; the former URL becomes invalid.
Mail includes the actual expiry timestamp. Owners can also resend username-only
invitations and copy the newly issued link. The server rejects self-demotion of
the last owner before updating membership, independently of disabled UI controls.

Рассылка ограничена по автору и по IP (`SlidingWindowLimiter`): раз проект теперь
заводит любой пользователь, без лимита приложение становится спам-релеем. Ошибка
отправки письма не роняет создание — приглашение остаётся, письмо отправляется
повторно (перевыпуск токена, прежний перестаёт работать). Повторное приглашение
того же адресата отзывает прежнее живое.

Регистрация по приглашённому адресу привязывает приглашение к новому логину
(`attachInvitationsToNewUser` в обработчике подтверждения email), но **не
принимает его автоматически**: тихое членство человек не заказывал.

Ссылка письма ведёт на `#/project-invite/<token>` — свой маршрут, потому что
`#/invite/<token>` уже занят регистрацией по админскому инвайту (`InviteRegister`).

### Проект при создании обычного разговора

`POST /api/conversations` принимает необязательный `projectId` и передаёт его в `VoiceChatDb.createConversation` (`apps/server/src/routes/rest.ts`, `apps/server/src/db/database.ts`). Непустой идентификатор разрешён только для проекта, доступного текущему пользователю: проверка выполняется до `INSERT`, а недоступный или несуществующий проект возвращает 404, поэтому строка разговора не появляется. Создание без проекта остаётся допустимым и сохраняет `conversations.project_id` как `NULL`.

Успешное создание атомарно записывает `project_id` вместе со снимком `skill_names` из проекта и возвращает `Conversation` с тем же `projectId`. Это прямой путь создания обычного разговора; отдельные ограничения специализированных assistant kinds остаются в `VoiceChatDb.createConversation`.

Доступ — по членству, а не по единственному владельцу: гейты
`isProjectMember` / единый публичный серверный
`VoiceChatDb.isProjectOwner(userId, projectId)` из `apps/server/src/db/database.ts`.
Аргументы передаются именно в порядке «пользователь, проект»; метод проверяет строку
`project_members` с совпадающими `username`, `project_id` и `role='owner'`, а не
`projects.created_by` или прежний `ownerId`. Любой участник работает с доской/задачами/колонками; правка
проекта, участники, машины, owner-защищённые merge/release-операции и удаление
требуют проектной роли `owner`. Владельцев может быть несколько, все они равноправны; `created_by` —
только информационная отметка создателя и дополнительных прав не даёт. Глобальная
роль `admin` также не создаёт членство и не подменяет проектного владельца.

Создатель садится владельцем в одной транзакции с дефолтными колонками; миграция
старых данных выполняет `INSERT OR IGNORE` из `projects.created_by`, поэтому
возвращает отсутствующего создателя-владельца, не меняя роли и даты остальных
участников и не создавая дублей. Назначить владельцем можно только уже добавленного
участника. Смена роли и удаление выполняются `IMMEDIATE`-транзакцией: проверка
числа владельцев и запись происходят под write-lock, поэтому параллельные запросы
не могут удалить/понизить всех владельцев. Последнему владельцу сервер возвращает
понятный отказ; при наличии второго владелец может понизить/удалить другого или
самостоятельно выйти. Изменения пишутся в неизменяемый
`project_member_role_audit` с project, target, actor, прежней/новой ролью,
действием и временем.

Проектная роль не меняет права GitHub или другого Git-сервиса. Git-операции
по-прежнему выполняются только через выбранную связанную машину и её настроенные
учётные данные; `canUseAgent`, доступность машины и доступ к репозиторию
проверяются отдельно. `assignee` задачи — только участник проекта
(валидируется на сервере). `deleteUserData` снимает членства, чистит назначения и
удаляет осиротевшие проекты.

Владение машиной неизменно задаёт `agents.user_id`. Рабочая конфигурация
проекта на машине остаётся в `project_machines`, но право других участников
хранится отдельно в `machine_project_shares` и по умолчанию выключено. Миграция
не копирует старые связи в предоставления. Переключать предоставление может только
владелец машины, только для выбранного проекта; изменения атомарно пишутся в
`machine_project_share_audit` с actor, machine, project, old/new и временем.
Персональный default хранится независимо в `user_project_machine_defaults` для
пары user–project. Его можно назначить на собственную машину независимо от
предоставления проекту либо на явно предоставленную доступную чужую машину.
`Project.defaultAgentId` остаётся отдельной legacy/production-настройкой и не
подменяет персональный выбор. Каталог проекта использует стабильный порядок:
сначала собственные, затем чужие машины, внутри группы — по имени. При чтении
каталога невалидный или offline-default заменяется первой online-машиной
из этого порядка; если кандидатов нет, строка default удаляется.

Единый гейт `canUseAgent(userId, agentId, projectId)` разрешает собственную
машину либо явно предоставленную машину действующему незаблокированному участнику.
Владение проектом дополнительных прав на машины участников не даёт. Отзыв или
исключение участника немедленно запрещает новые операции; сохранённый персональный
default становится неэффективным. Каталог не возвращает непредоставленные чужие
машины. Для явно предоставленной машины действующему участнику возвращаются
`path`, `reposRoot`, `sshHost` и `sshUser`; менять их может только владелец
машины.

Четыре рабочих поля (`path`, `reposRoot`, `sshHost`, `sshUser`) у собственной
машины редактируются независимо от предоставления проекту, у чужой всегда
readonly. При первом сохранении собственной непривязанной машины сервер создаёт
строку конфигурации в `project_machines`, но не создаёт доступ в
`machine_project_shares`: остальные участники её по-прежнему не видят и не могут
использовать. UI сохраняет персональный default отдельным каналом
`projects:setUserDefaultMachine` через `PUT …/machines/default`; legacy/production
`projects:setDefaultMachine` продолжает использовать `POST …/default-machine`.

## Контракт (REST + WS + мост)

Пути и типы — в `packages/shared/src/projects.ts` и `REST`/сообщениях
`packages/shared/src/protocol.ts`, IPC-каналы — в `packages/shared/src/ipc.ts`
(`projects:*`, `board:get`, `columns:*`, `tasks:*`). Роуты —
`apps/server/src/routes/projects.ts` (`registerProjectRoutes`, регистрируется в
`server.ts`); все под Bearer, не в `isPublic`.
Перемещение задачи (`tasks:move`) принимает
соседей `afterId`/`beforeId` (id, не индексы); сервер считает ранг в транзакции.
Вместе с целью клиент присылает необязательный `fromColumnId` — колонку карточки
до оптимистичного переноса; сервер по нему отличает настоящую смену стадии от
повтора и сортировки.

Три направления переноса — не просто смена колонки, а серверные операции с
побочными эффектами, и все они описаны в [ci-runner.md](features/ci-runner.md):
`backlog`/`preparation` → `preparation` запускает preparation-run,
`development` → `backlog` синхронно исключает ожидающий ран из очереди и
отказывает 409, если ран уже выполняется, а `ready` → `development`
автоматически ставит в очередь обычный development-run и переносит карточку
только после успеха (идемпотентно: активный ран задачи переиспользуется,
ошибка оставляет карточку в `ready` и показывается тостом). Остальные
перемещения, включая сортировку внутри колонки, никакой очереди не трогают.

Важно: общий `POST /api/projects/:id/tasks/:taskId/move` не является универсальным
workflow-гейтом. `apps/server/src/routes/projects.ts` отдельно обслуживает
`ready` → `development`, возврат активной разработки в backlog и запуск
preparation-run, но общий fallback напрямую вызывает `VoiceChatDb.moveTask`.
Метод БД проверяет членство, существование задачи и принадлежность целевой колонки
проекту, рассчитывает позицию и меняет колонку, но не вызывает
`canTransitionWorkflow` и не проверяет Component QA, Integration Tests,
Automated QA, Manual QA или merge gate. Проверенные автоматические переходы этих
стадий выполняются их специализированными QA/merge-сценариями; наличие стрелок
само по себе не добавляет защиту gate к произвольному ручному переносу.

## Завершённые задачи уходят с доски (как в Jira)

Колонка «Готово» иначе копит карточки бесконечно. Момент попадания в колонку с
семантикой `done` пишется в `tasks.done_at` (`moveTask` ставит его и сбрасывает
при возврате в работу, `createTask` — если карточку сразу создали в «Готово»;
миграция проставила лежащим в done `updated_at`). Порог — настройка проекта
`projects.done_retention_days`: по умолчанию 14 дней, `0` — убрать в конце дня
завершения, `NULL` — не скрывать никогда; правится в `ProjectSettings` (только
владелец). Ровно 0 мс не берём специально: в «Готово» карточку переносит не
только человек, но и CI-раннер после успешного мержа
([ci-runner.md](features/ci-runner.md#куда-уезжает-карточка-после-рана)), а
карточка, исчезнувшая с доски в ту же секунду, читается как пропавшая работа.

Порядок в колонке с `semanticType: 'done'` задаёт тот же момент входа:
`compareTasksInColumn` из `packages/shared/src/projects.ts` выводит сверху
наиболее поздний `doneAt`, поэтому последующая правка карточки (`updatedAt`) его
не меняет. При возврате в рабочую колонку метка сбрасывается, а новый перенос в
Done ставит её заново; перенос между done-колонками её сохраняет. Строки без
`doneAt` (старые данные) идут после помеченных и стабильно упорядочиваются по
`position`, затем `createdAt` и `id`; этот же fallback разрешает одинаковый
`doneAt`. Сервер сортирует снапшот доски после фильтрации.

Правило одно на всех — `isCompletedHidden` в `packages/shared/src/projects.ts`.
Фильтрует **сервер** (`getBoard(..., { includeCompleted })`), иначе payload
доски рос бы вместе с историей: `GET /api/projects/:id/board?includeCompleted=1`
и кадр `board.subscribe` с тем же флагом (подписка помнит его, чтобы живые
`board.update` приходили в том же составе). Задача не удаляется: переключатель
«Показать завершённые» в шапке доски запрашивает её заново, а прямая ссылка
`#/projects/:id/task/:taskId` на отсутствующую в снапшоте карточку один раз
включает этот флаг сама (эффект в `App.tsx`).

Сам флаг — часть **вида доски**, который с круга 5 живёт на сервере
(`board_views`, `GET/PUT /api/projects/:id/board/view`): фильтры, свимлейны,
«скрытые» и «завершённые» открываются одинаково на любом компьютере.
`BoardView` also stores `overdueOnly` and `completedOnly`; the shared sanitizer
accepts only booleans, so old saved JSON receives false defaults and malformed
clients cannot persist truthy strings or numbers.
Раньше и то и другое жило только в памяти, и каждая перезагрузка (а на проде —
каждый деплой) возвращала доску к исходному виду.

## Чаты завершённых задач скрыты из списка бесед

Серверная видимость чата задачи определяется только `semantic_type` текущей
колонки задачи. `done` скрывается по умолчанию и возвращается флагом
`includeCompleted`; `cancelled` скрывается всегда из стандартных списков, поиска
разговоров и полнотекстового поиска сообщений, включая запросы с этим флагом.
Фильтры `NOT_DONE_TASK_CHAT`/`NOT_CANCELLED_TASK_CHAT` применяются в SQL до
сортировки, лимита и курсора. Название, UUID, цвет, позиция и порядок колонки,
`tasks.done_at` и статус CI-рана не участвуют: CI-ран со статусом `cancelled` не
скрывает чат задачи в активной колонке.

Скрытие обратимо и ничего не удаляет: `task_id`, разговоры (основной и
дополнительные), сообщения, вложения, ходы и раны сохраняются. Возврат задачи в
любую колонку с семантикой, отличной от `cancelled`, снова включает её разговоры
в стандартные выборки; для `done` по-прежнему действует пользовательский фильтр.

Доступ не теряется и не расширяется: `getConversation` сохраняет проверку
владельца, поэтому прямая ссылка `#/chat/:id` и кнопка «Открыть чат» на карточке
(`POST /api/projects/:id/tasks/:taskId/chat`) работают у пользователя с правами,
а чужой разговор остаётся недоступен. Прямое открытие отменённого чата не
добавляет его в стандартный список. Если чат был открыт при отмене, экран,
черновик и активный ход сохраняются, строка исчезает из Sidebar, а
`TaskChatHeader` показывает «Задача отменена». Если последний CI-ран упал, а задачу после этого
вручную перенесли в `done`, открытый/показанный фильтром чат перестаёт выглядеть
ошибочным: старый ран остаётся доступен в ленте, но его `failed`/`timeout` не
перекрывает факт завершения задачи. Переключатель `showDoneTaskChats` (localStorage
`vc.sidebar.doneTaskChats`) — иконка-фильтр над списком бесед и галка
«Показывать чаты завершённых задач» в шапке доски рядом с «Показать
завершённые».

Сервер решает, кто виден, но открытая страница узнаёт об этом сама: строка чата
уходит и возвращается без перезагрузки. Стор перезапрашивает список бесед по
событиям — `ci.done`, терминальный `ci.summary`, `chat.message` в фоновый чат и
`board.update`, в котором изменился набор задач в колонках `done`/`cancelled`. Подробности и
защита от шторма запросов принадлежит Core UI. Module details: `core-ui:README.md`.

## Создание задачи по запросу ассистента

Ассистент может завершить ответ одним или несколькими блоками `task-launch`; парсер в `packages/shared/src/prompt.ts` убирает корректный суффикс из видимого текста. Одиночный блок сохраняется в прежнем `message.meta.taskLaunch`, а несколько предложений — в `TurnMeta.taskLaunches` как независимые `TaskLaunchProposal` со стабильными `id` (контракт в `packages/shared/src/types.ts`). Это сохраняет обратную совместимость со старыми сообщениями.

Состояние предложения является частью метаданных сообщения. При показе карточки `chatStore.ts` ставит элементу `status: 'opened'`, а после выбора — `created` или `declined`; целиком обновлённые метаданные уходят через `messages:updateMeta` / `PATCH /api/conversations/:id/messages/:messageId`, после чего сервер сохраняет JSON в SQLite. `opened` не даёт закрытому черновику открыться повторно после перезагрузки.

Карточка предоставляет ровно три действия. «Создать в TODO» создаёт карточку без запуска ранов. «Создать в подготовке к разработке» вызывает единую серверную операцию `/api/projects/:id/task-launch/preparation`: сервер до создания требует ровно одну колонку с `semanticType === 'preparation'`, создаёт задачу сразу в ней и запускает штатный task preparation-run; имя, позиция и UUID колонки не являются бизнес-признаками. «Работать в текущем чате» не создаёт карточку. Новый выбор отправляет точный текст `Пользователь выбрал: создать предложенную задачу в подготовке к разработке`.

Ключ идемпотентности составляется из сообщения, предложения и действия. Результат сохраняется сервером в `task_launch_results`: повтор возвращает прежнюю задачу и фактический активный/успешный preparation-run, не создавая development-run. Если задача создана, а синхронный запуск подготовки завершился ошибкой, сервер возвращает частичный результат с `taskId`, причиной и `canRetry`; повтор запускает только подготовку. Набор допустимых семантик колонки определён в `packages/shared/src/projects.ts`: `backlog`, `preparation`, `ready`, `development`, `component_qa`, `integration_tests`, `automated_qa`, legacy `testing` и `qa_preparation`, `manual_qa`, `awaiting_merge`, `merge`, `decision_required`, `done`, `cancelled`, `custom`.

Для TODO поля черновика уходят через `tasks:create`, а для подготовки — через `tasks:createFromProposalInPreparation`; обе операции получают выбранного исполнителя вместе с остальными полями карточки. Сервер заново определяет автора из сессии и проверяет итоговое назначение, поэтому клиентское предварительное заполнение не заменяет серверную границу.

При выборе создания таска сервер сразу создаёт приватный связанный чат автора; для эпика и стори чата нет.

Серверная граница назначения находится в `VoiceChatDb.createTask` и `updateTask` (`apps/server/src/db/database.ts`). Пользовательское создание передаёт `source`: `created_by` и исторический снимок `created_by_name` берутся только из серверной сессии, а поле `createdBy` в REST-теле отклоняется. Отсутствующий или `null` `assignee` означает автоматическое назначение на создателя; явный исполнитель допустим только как активный, незаблокированный участник того же проекта, иначе вся транзакция откатывается. Внутренний вызов без `source` считается системным: автора и случайного исполнителя у него нет, аудит получает способ `system`.

Создание задачи, увеличение project task sequence, строка `task_creation_audit` и привязка `task_creation_requests` выполняются одной SQLite-транзакцией. Заголовок `Idempotency-Key` уникален в рамках инициатора: повтор возвращает исходную задачу и не создаёт второй аудит. Аудит хранит проект, задачу, автора и его историческое имя, итогового исполнителя, источник и способ `automatic`, `explicit` либо `system`. Миграция добавляет nullable-поля автора без бэкфилла и не меняет старые `assignee`; поэтому неизвестный legacy-автор отображается как «Нет данных». Переназначение через `updateTask` меняет только `assignee`.

`getProject` присоединяет таблицу пользователей и возвращает участникам признак `ProjectMember.active`, поэтому заблокированный пользователь остаётся видимым участником проекта, но исчезает из вариантов назначения. После успешной мутации существующие обновление store/доски и `BoardHub` доставляют карточку с раздельными `createdBy`/`createdByName` и `assignee`; подробное представление показывает автора отдельно, а доска и открытая карточка отражают исполнителя без перезагрузки.

## Реалтайм (BoardHub)

Живые изменения доски рассылаются по WS: `apps/server/src/projects/boardHub.ts` —
процесс-глобальный stateless-эмиттер (`emit(projectId)` после успешных REST-, CI- и
QA-мутаций, `onChange` для сессий), по образцу `AgentRegistry.onChange`.
Per-connection подписка в `session.ts` принимает `board.subscribe`, проверяет членство
через существующее чтение доски и затем отправляет только лёгкие
`{t:'board.changed', projectId}`; полный `Board` по WebSocket не передаётся.
`board.unsubscribe` и закрытие сокета снимают логическую подписку.

Тот же hub имеет отдельный лёгкий канал `emitPreparationRun` /
`onPreparationRunChange`: сессия фильтрует его по владельцу соединения и отправляет
`preparation.run.updated` с `projectId`, `taskId`, `runId`, не перечитывая доску. Тем же путём (BoardHub → KanbanService → standalone-шина → remote-мост → session) идёт `release.updated {projectId, releaseId, status}` для Release Center — см. [releases.md](features/releases.md).
Текстовые дельты подготовки используют только этот адресный канал и не создают
`board.changed` для каждого фрагмента лога.

Изменения учтённых копий репозитория задачи идут ещё одним адресным каналом
`emitTaskRepositories` / `onTaskRepositoriesChange`. `MergeRunManager` публикует
его после регистрации task repository и после успешного удаления хотя бы одной
копии. WS-сессия перед отправкой `task.repositories.updated` с `projectId` и
`taskId` проверяет текущий доступ чтением доски.
Источники — `apps/server/src/projects/boardHub.ts` и `apps/server/src/session.ts`.

Единственный источник полного снимка доски — `GET /api/projects/:projectId/board`.

### Универсальный ассистент виджета

С 2026-08-31 канбан-ассистент работает инструментами `mcp__kanban__*`, знает,
что открыто на экране, управляет интерфейсом пользователя и ведёт планы работ —
всё это описано в [features/kanban-assistant.md](features/kanban-assistant.md).
Описанный ниже режим предложений (`propose.*`) остался запасным путём: сервер
включает его, когда инструменты канбана не подняты (`deps.kanbanMcpBaseUrl`
пуст), и тогда поведение ровно такое, как в этом разделе.

Общий контракт находится в `@voicechat/shared/widgetAssistant`:
`WidgetAssistantContext<TSelection>`, `WidgetAssistantAdapter` и union
`WidgetAssistantCommand`. Контекст содержит только безопасный срез проекта
(id, имя, описание, технологии, навыки), идентификатор/тип виджета, его selection
и последние значимые действия — токены, пути машин и настройки авторизации в
него не входят. Для канбана selection включает актуальные колонки, семантический
список карточек с ревизией, открытую карточку целиком и редактируемое поле в
фокусе. В `recentActions` остаются
последние 20 открытий карточек, выборов полей и исполненных команд ассистента. Для каждого пользователя и проекта сервер создаёт ровно один приватный разговор с `assistant_kind='kanban'`, `scope='kanban'` и `project_id` текущего проекта. Он скрыт из обычного списка чатов, но остаётся доступен во встроенном ассистенте. `GET /api/projects/:projectId/kanban-assistant` без `conversationId` возвращает этот разговор, а с `conversationId` принимает только разговор с теми же `scope='kanban'` и `projectId`; чужой, проектно не связанный или разговор другой области безопасно заменяется приватным. Реплика сохраняется обычным `messages:add` в фактически
загруженный разговор, затем отправляется как `claude.send` с тем же id и проходит
через общий `TurnManager`; безопасный `assistantContext` добавляется к промпту
только на время хода и не засоряет видимую историю. Поэтому стрим и ответы
переживают F5 так же, как в обычном чате.

Ответ ассистента разбирается `parseWidgetAssistantReply` как JSON-envelope
`{text, commands}`. Неизвестные команды и поля patch отбрасываются:
поддержаны навигация в настройки/карточку, предложения создать или изменить
карточку, перефразирования, критериев приёмки и безопасного набора
пользовательских настроек (включая provider/model). Этот же контракт предназначен для будущих адаптеров
проводника, консоли и браузера. Служебный чат по умолчанию динамически наследует
`llmEngineId/provider/model` проекта. В раскрываемых настройках ассистента можно
задать собственные три значения; кнопка «Сбросить к проекту» записывает `NULL` и
возвращает динамическое наследование, поэтому последующие изменения проекта
применяются без копирования конфигурации в разговор.

В шапке ассистента расположен селектор чатов проекта: он запрашивает `conversations:list` с `scope='kanban'`, обязательным текущим `projectId` и `includeCompleted`, а приватную беседу получает через `kanbanAssistant:get`. Новый чат панели создаётся сразу с `scope='kanban'` и тем же `projectId`, а не создаётся обычным с последующей перепривязкой.

Чат карточки подчиняется тому же инварианту: `openOrCreateTaskChat` сохраняет `scope='kanban'` и `project_id` проекта задачи. Если у пользователя уже есть старый чат этой карточки, повторное открытие обновляет оба поля из достоверной связи `task_id` с переданным доступным проектом, восстанавливая изоляцию без потери истории. Источник поведения — `apps/server/src/db/database.ts`.

Инструментальный контракт версии 1 также находится в
`@voicechat/shared/widgetAssistant`: `describe/query/get/action`, `WidgetToolScope`
и типы запросов/ответов. У канбан-адаптера нет URL из запроса или произвольного
HTTP: серверный реестр знает только разрешённый `kanban`. `describe` сообщает
фиксированные возможности адаптера, а `get` читает одну карточку из доступной
пользователю доски. Перед каждым ходом текущий UI вызывает `widget:query` с
семантическим снимком всей доски. Непустой снимок имеет приоритет (`source='ui'`);
если UI-состояния нет или в нём нет элементов, адаптер перечитывает доску из БД
(`source='api'`). Результат попадает в эфемерный `assistantContext.toolResults`,
а не в историю чата.

Каждый вызов ограничен Bearer-пользователем, обычным или приватным
kanban-разговором того же проекта, `widgetInstanceId` и `turnId`, который обязан
быть сообщением этого разговора. После отображения `WidgetProposalCard` клиент передаёт подтверждение,
id сообщения-предложения и идемпотентный ключ. Шлюз поддерживает
`kanban.task.create` с теми же обязательными полями, что и форма новой карточки
(`columnId`, `title`, плюс разрешённые необязательные атрибуты), и
`kanban.task.update`; обновление дополнительно требует
`expectedVersion=Task.updatedAt`. В разрешённых атрибутах создания и изменения
есть в том числе `agentId`, поэтому ассистент может назначить карточке агента.
Сервер отклоняет чужой scope, неподтверждённый или устаревший update; повтор того
же ключа в пределах жизни процесса возвращает сохранённый в памяти результат с
`replayed=true`. Успешное применение пишет структурированное событие
`widget.action` в runtime-log и вызывает `boardHub.emit`; отдельного хранилища
аудита или идемпотентности у шлюза нет. Обычный `board.update` заменяет снимок
активной доски в UI, поэтому следующий query видит новую ревизию.

## Папка на машину, машина по умолчанию, связь с чатом (итерация 2)

An attached [local stand](machines.md#local-stands-in-chat) takes precedence
over the usual project machine and remote working directory on subsequent
ordinary workspace turns. It leaves project paths and task workspaces intact.
An explicit `none` execution target still disables remote execution.

New machine bindings for project and task chats both use
`projects/<projectId>/chats/<conversationId>`. Task checkout directories keep
their own layout. A [machine storage move](machines.md#default-machine-storage-and-migration)
rebases the project's machine paths while retaining the production checkout configuration.

У проекта на каждой машине — своя рабочая папка: `project_machines.path`
(`setProjectMachinePath`). Одна машина — по умолчанию: `projects.default_agent_id`
(`setProjectDefaultMachine`; снятие машины сбрасывает дефолт). `ProjectDetail` несёт
`machines: {agentId, path}[]` и `defaultAgentId`. Всё это правит владелец во
вкладке «Настройки» страницы проекта (`ProjectSettings`) — там же и удаление
проекта: после него уводим на другой доступный проект, а если их не осталось —
в пустое состояние.

Каталог во вкладке «Настройки проекта → Машины» показывает для каждой машины
текущую загрузку. Поле `ProjectMachine.load` — это одно целое число: количество
активных CI-запусков, назначенных агенту, которое сервер получает из
`countActiveCiRunsByAgent()`; `0` означает, что активных запусков нет, `1` — что
идёт один запуск. Это не дробь и не отношение к лимиту ёмкости.

`default_agent_id` — обычная колонка, без внешнего ключа на `agents`, поэтому
удаление самой машины (не отвязка от проекта, а `DELETE /api/agents/:id`) её не
трогает автоматически: это отдельно чистит `db.deleteAgent` (см. «Подключение и
жизненный цикл» в [machines.md](machines.md)). Без этой чистки CI-ран проекта
(`runManager.ts` берёт `project.defaultAgentId` для старта) уходил бы на машину,
которой больше нет.

Чат привязывается к проекту полем `conversations.project_id`
(`setConversationProject`, REST `POST /api/conversations/:id/project`, канал
`conversations:setProject`). При привязке сервер сохраняет у чата
`exec_target = NULL`: это динамическое наследование персонального default текущего
пользователя, а не копия project default. Рабочая папка также не копируется; навыки
становятся `skills` проекта. Контекст проекта (id, имя, git/технологии/навыки/описание) дописывается в промпт
каждого связанного хода в `turns.ts`; id и имя есть даже у пустого проекта.
LLM-поля чата при привязке сбрасываются в `null`: это метка динамического
наследования, а не скопированное значение. Эффективная цепочка обычного хода:
переопределение чата → строка проекта в `ci_llm_configs` → настройки пользователя.
Существующие строки `ci_llm_configs(owner_type='project')` остаются проектными
переопределениями; отсутствие строки означает наследование. `GET /api/projects/:id/ci/llm`
возвращает `config`, `inherited`, `overridden`, а `DELETE` удаляет override. В редакторе
проекта это действие — «Сбросить и наследовать». Та же кнопка у чата возвращает в форму
эффективную настройку проекта (либо пользователя), а при сохранении записывает `null` в
`llm_engine_id`, `llm_provider`, `llm_model`; совпадающее с наследуемым собственное значение
также схлопывается в `null`, поэтому последующие изменения предка применяются динамически.
Та же эффективная пара видна модели через `mcp__kb__runtime_context`; инструмент
не выдаёт секреты.

Для чата с
проектом сервер заново разрешает персональный default пользователя и путь effective
машины; явный override разговора имеет приоритет.

Проекты пока одновладельческие для выполнения: exec идёт только по своим машинам
(изоляция агентов не меняется).

## Навыки по умолчанию, навыки карточки и связанный чат

В настройках проекта (`ProjectSettings`) владелец задаёт **навыки по умолчанию**
отдельно для Эпиков, Стори и Тасков — `projects.default_skills_{epic,story,task}`
(JSON-массивы), в домене `ProjectSummary.defaultSkills`. При создании элемента
(`createTask`) навыки его типа копируются в карточку — колонка `tasks.skills`
(`Task.skills`); если навыки переданы явно, они перекрывают дефолт. В карточке
(`TaskModal`) навыки правятся как метки: авто-добавленные можно убрать, свои —
дописать (`updateTask({ skills })`).

Каждая карточка умеет открыть **связанный чат**. `openOrCreateTaskChat(userId, projectId, taskId)`
идемпотентен по (пользователь, задача): находит чат текущего юзера с
`conversations.task_id = taskId` или создаёт новый, привязанный к задаче и её
проекту (машина/папка — дефолт проекта, навыки чата = `Task.skills`;
provider, model и разрешённый `llmEngineId` — из пользовательских `Settings`).
Смена пользовательских настроек сразу синхронизирует LLM-снимок всех его
связанных чатов; повторное открытие применяет тот же инвариант. Чаты приватны на
пользователя, поэтому у каждого участника — свой
связанный чат. `getBoard`
подтягивает `Task.chatId` (id чата текущего юзера) корр. подзапросом. REST —
`POST /api/projects/:id/tasks/:taskId/chat` (`tasks:openChat`).

Чат к **таску** создаётся для автора сразу вместе с пользовательской задачей:
`TasksRepo.createTask` после успешного создания вызывает идемпотентный
`openOrCreateTaskChat`, когда задан пользовательский `source`; это охватывает
обычный REST и `task-launch`, включая повтор по `Idempotency-Key`. Для остальных
участников чат создаётся при первом открытии карточки: `TaskModal` зовёт
`ensureTaskChat` (тот же идемпотентный `tasks:openChat`, но без перехода на чат).
Системные создания без `source`, эпики и стори чат автоматически не получают.
`CiRunManager.start` тоже вызывает `openOrCreateTaskChat` и пишет
`ci_runs.conversation_id`: туда дублируются вопросы модели и уходит резюме
законченного рана. Когда ран вычислил изолированный путь клона, он обновляет у
этого чата `execTarget` и `workdir` на машину рана и
`{repos_root}/{project}/{task_number}/{slug}`. До первого рана новый чат использует
путь проекта как безопасный fallback; после запуска команды связанного чата и
шапка задачи смотрят в тот же корень репозитория, что remote-MCP модели CI (см. [features/ci-runner.md](features/ci-runner.md)).

Имя нового связанного чата — **«Задача &lt;заголовок карточки&gt;»**: в общем списке
чатов такой чат сразу отличим от обычного разговора. Переименовать его можно
как любой другой (`conversations:rename`), и переименование ничем не блокируется —
заголовок задачи с ним больше не связан. Чаты, созданные до префикса, `migrate()`
переименовывает один раз и только если имя всё ещё равно заголовку задачи
(значит, пользователь его не менял).

Чат задачи знает свой контекст с двух сторон. Для модели — блок
«## Контекст задачи» в промпте хода (`turns.ts`, рядом с контекстом проекта):
иерархия, критерии приёмки, этап воркфлоу, машина, рабочая папка, режим
последнего рана. Источник — `GET /api/conversations/:id/task-context`
(`db.getTaskChatContext`, канал `conversations:taskContext`), в сторе —
`taskChatContext`; контекст помечен своим `conversationId`, и шапка видна только
в том чате, которому принадлежит (почему так — в [ui.md](ui.md), «Компоненты и
поверхности»). Ключи задач (`issueKey`/`projectKey`) переехали из
`kanbanMeta.tsx` в `packages/shared/src/projects.ts`, потому что их считает и сервер.

## Смена роли доходит до открытой страницы

Роль в проекте живёт в `projectDetail.role`, а `syncBoard` перечитывает только
доску — поэтому понижение владельца до участника на открытом экране настроек
ничего не меняло: человеку по-прежнему предлагали «Удалить проект» и правку
полей, а сервер эти действия уже отклонял.

Теперь смена состава участников помечается видом события
(`NotificationHub.emit(projectId, userId, 'membership')`), и WS-сессия шлёт по
ней **два** кадра: прежний `task-preparation.notifications.invalidate` (после
смены состава список доступных уведомлений другой) и новый
`project.membership` — по нему клиент зовёт `refreshMembership`, перечитывающий
деталь открытого проекта и список. Обратной подстановки быть не должно:
перечитывать проект по кадру уведомлений нельзя, он приходит на каждое событие
рана.

## Раздел «Код»: рабочие копии проекта (2026-08-31)

Вкладка «Код» страницы проекта требует возможности `git` у типа проекта и служит
точкой входа: список рабочих копий (`GET /api/projects/:id/git/workspaces`) собирается
**только из БД** — активные `ci_workspaces` задач, их `task_repositories`
(dev-копии и merge-клоны) и папка проекта на машине по умолчанию. Машины при этом не
опрашиваются, поэтому вкладка открывается мгновенно даже когда половина машин офлайн;
состояние git читается уже после выбора копии.

Права: чтение доступно любому участнику проекта, все мутации (правка файла, checkout,
создание ветки, коммит, push) требуют нового полномочия `repository:write` — оно есть у
`developer` и `admin`, но не у `tester`/`observer`. Поверх права действуют два барьера,
которые оно не обходит: режим доступа машины проекту «только чтение»
(`machine_project_shares.access`) и политика машины `allowWrite: false`.

Панель работает **выше по течению**, чем merge-runner: она отправляет ветку задачи, а в
`main` попадают только через merge-ран и релизы (в `main`/`master`/`release/*` панель
не пушит вовсе — 403 `protected_branch`). Успешный push из панели обязательно обновляет
`ci_workspaces` (`updateCiWorkspaceRevision`, `pushed = 1`), а ручной коммит — с
`pushed = 0`: merge-ран берёт источник из последней **отправленной** записи
(`findLatestPushedCiWorkspace`), и без этой записи он слил бы устаревший SHA.

## Компоненты проекта в Make и быстрый тикет к слиянию (2026-09-05)

Make умеет открывать компоненты **реального репозитория**, а не только своей песочницы.
Источник — рабочая копия проекта на машине (`GitWorkspaceService`), поэтому прав, локов и
проверок доступа новых нет: маршруты `/api/projects/:id/components*`
(`apps/server/src/routes/projectComponents.ts`) стоят под теми же тремя слоями, что панель
кода, — `repository:write` на любой не-GET (`users/auth.ts`), возможность типа проекта `git`
и `resolve()` сервиса рабочих копий.

**Список компонентов у двух источников.** Живой Storybook отвечает `/index.json`, и это
лучший источник: в нём настоящие `storyId`, они же адрес кадра. Пока Storybook не поднят,
список собирается `git ls-files '*.stories.*'` (скрипт `storyFilesScript`, метод
`GitWorkspaceService.storyFiles`, потолок вывода 64 КБ с честным признаком `truncated`), а
стори одного файла разбираются по клику тем же `parseStoryFile`, что у песочницы Make.

**Два разных пути «Make и проект», не путать.** `make:projectFiles`/`make:projectLinks`/
`make:projectPull` копируют файлы репозитория на машине **в песочницу** Make (до
`MAKE_PROJECT_SYNC_MAX_FILES`), чтобы ассистент работал с ними как со своими. Вкладка
«Репозиторий» ничего не копирует: она читает и пишет прямо в рабочую копию через
`projects:git*`, и правка сразу оказывается в ветке. Первый путь — про черновик по мотивам
проекта, второй — про изменение самого проекта.

**Модули dev-сервера переписываются прокси.** Vite отдаёт ESM с абсолютными импортами
(`from "/@vite/client"`), и браузер резолвил бы их относительно origin sislexa — на стенде это
давало 404 на каждый модуль и пустой кадр. Поэтому `rewritePreviewBody` для хостов
`*.machine.internal` переписывает и JavaScript: `rewriteModuleSpecifiers` переводит абсолютные и
относительные спецификаторы `import`/`export from`/`import()` на `/api/preview?url=…`, голые имена
пакетов не трогает. Внешних сайтов Reader это не касается — переписывание включено только для машин.

**Storybook живёт в PTY-сессии машины** (`apps/server/src/components/storybookSessions.ts`,
ptyId `storybook:<workspaceId>`). Не `exec`: он убивает группу процессов по таймауту, а нам
нужен dev-сервер на часы. Готовность определяется не по выводу процесса, а пробой
`/index.json` через `AgentRegistry.http` — `storybook dev` печатает адрес задолго до того,
как соберётся первый бандл, и кадр, открытый раньше, ловил бы таймаут моста. Порт ищется
свободный в диапазоне 6006…6046 среди наших же сессий. Остановка — Ctrl-C и `ptyKill`.
Сессии живут в памяти процесса, поэтому у панели есть **подхват**: если на порту уже отвечает
`/index.json`, `start` не поднимает второй процесс, а подключается к существующему и помечает
сессию `adopted` (в шапке — «запущен вне панели», «Остановить» недоступна: процесс не наш).
Подхват делается только по явному запуску и только когда своих сессий на машине нет — иначе
занятый порт принадлежит соседней копии. Плюс список компонентов у подхваченной сессии
сверяется с `git ls-files` копии: индекс без пересечения по путям сториз считается чужим, и
список берётся из репозитория. Ключ сессии включает каталог копии — у `project:<agentId>` путь
меняется в настройках машины, и без этого панель показывала индекс прежнего репозитория как свой
(поймано на стенде).

**Падение команды видно сразу.** Команда уходит в живой shell, и его `pty.exit` не наступает,
когда падает только она: «Missing script: storybook» выглядел как бесконечная сборка до самого
таймаута. Поэтому к команде дописывается строка-сентинел `printf '\n__VCSB_<id>_%d__\n' $?`
(тот же приём, что в `console_run`: `%d` в эхе ввода не подходит под `(\d+)`), и её появление
до готовности переводит сессию в `failed` с кодом выхода.

**Быстрый тикет** (`apps/server/src/components/componentTicket.ts`) закрывает единственный
разрыв между правкой руками и merge-раном: запись `ci_workspaces` с `pushed = 1` создавал
только dev-ран. Сервис делает ровно то же, что CI: ветка по `ciBranchTemplate` от базовой,
коммит выбранных путей, push, `createCiWorkspace` + `updateCiWorkspaceRevision(pushed=true)`,
и карточка сразу заводится в колонке `awaiting_merge`. Права на копию проверяются **до**
создания задачи — иначе на доске оставался бы тикет без ветки, у которого «Слить» никогда не
включится. Рабочая копия возвращается на базовую ветку в `finally`, даже после отказа push:
общая папка проекта, оставленная на ветке задачи, ломает системный ход проекта, который ждёт
`main`. Подготовка, CI и QA этот путь сознательно минует — merge-ран со своими проверками
(конфликты, тесты, обновление БЗ) остаётся обязательным.

## Автопилот ассистента виден и правится в инспекторе контекста

`Conversation.assistantAutonomy` (`auto` | `confirm`) решает на сервере
(`mcp/kanbanMcp.ts`, `allowMutation`), применяет ли ассистент изменения доски
сам или спрашивает каждое; необратимое — деплой и удаление — спрашивается
всегда. Переключатель жил только в шапке панели ассистента, поэтому на вопрос
«что модель сможет сделать в этом чате» инспектор контекста отвечал неполно.

Теперь это пункт `assistant-autonomy` снимка (только у чатов с проектом: без
доски автопилоту нечего делать) с правкой прямо из карточки через мост
`kanbanAssistant:setAutonomy`. Правка доступна не только админу: доска — данные
проекта, а не безопасность платформы.
