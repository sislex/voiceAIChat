---
updated: 2026-12-25
checked: a7cbda58d

title: Интерфейс: React, store, remote-мосты и голосовой UX
areas:
  - packages/shared/src/github.ts
  - apps/server/src/browserUi
  - packages/shared/src/browserUiRelease.ts
  - scripts/application-frontend.mjs
  - scripts/application-frontend-server.mjs
  - apps/server/src/routes/applicationFrontends.ts
  - packages/shared/src/uiPerformance.ts
  - apps/server/src/routes/uiPerformance.ts
  - apps/server/src/server.ts
  - packages/shared/src/protocol.ts
  - apps/server/src/turns.ts
  - packages/shared/src/types.ts
  - apps/server/src/db/database.ts
  - apps/server/src/db/repos
  - apps/server/src/routes/rest.ts
  - scripts/core-ui-artifact.mjs
  - scripts/core-contracts-release.mjs
---

# Интерфейс: React, store, remote-мосты и голосовой UX

## Built-in text administration boundary

Core's administrator-only built-in registry/detail/write/history endpoints are
documented in [Studio HTTP contracts](protocol.md#studio-http-contracts).
The Core UI owner implements the Library tab and its editor; Core's Shared
source types alone do not prove that a published UI artifact contains the tab.
Effective texts apply when the next attempt loads Builtins. Snapshot diffs use
the current override revision, while retained attempt snapshots keep the exact
prior text. Tool-description edits preserve schemas and permissions.

## Make GitHub settings contract

Core exposes GitHub access metadata and Make project defaults through
[authenticated REST](protocol.md#github-access). These responses contain no
token value. The internal credential RPC is for Make-to-Agent delivery;
it is not a browser settings response. The default Make template is `html`.
Repository allocation uses the Make conversation ID and creates no separate
Core project. This Core change publishes no UI archive.

## Model API stand warning

`dev-stand-local.mjs` passes `SISLEXA_STAND_MODEL_API=1` to the source Core UI
for the portable model API configuration. The owner renders the warning about
disabled Make/KB/Kanban MCP and spending from the token owner's balance.
Core suppresses workspace tools when model API transit is unavailable or
`chatTextOnly` is enabled. A live transit can still expose [Chat file tools](llm.md#storage-backed-chat-attachments)
for reading and creating files and generating images. With available transit and text-only disabled, the
consumer retains its own workspace tools. This changes no published UI archive. See [consumer mode](llm.md#local-stand-consumer-mode).

The context snapshot exposes `mcp-web` when configured. Applying Required
preserves Web availability. The conversation can still toggle this item
unless it is explicitly inherited from `requiredContextItems`. Details list
`web_fetch` and `web_open` for all models and `web_search` for Gemma. The Web
MCP relay exposes `web_open` when the service advertises it; the service advertises
that tool only when its browser engine is configured.

## Speech availability consumer contract

Minimal builds can discover speech from the upstream model API and configure
Core's existing remote speech clients. Browser voice frames and renderer
ownership remain unchanged. See [speech API](stt-tts.md#speech-api-proxy).

Core capabilities and speech error frames now include optional `code` and
`retryable`. Configured but unreachable runners report the user-facing messages
`Распознавание речи пока недоступно` and `Озвучка пока недоступна`; availability
recovers after a successful health probe. See [the wire contract](protocol.md#voice-module-configuration).
Core's default local RAM threshold no longer disables configured remote speech
runners unless explicitly overridden with `VC_MIN_MEM_STT/TTS`. Runner health
and model diagnostics remain authoritative; see [speech availability](stt-tts.md#доступность-функций).
Rendering and retry controls remain owned by Core UI; this change publishes no UI artifact.

## Codex catalog consumer contract

The shared catalog defaults to `gpt-6.2-sol`; `gpt-5.5` is removed and
`gpt-6.3-astra` is selectable (runner 0.3.14 or newer). Core resolves stale account and
conversation selections to the first allowed catalog model before dispatch.
The renderer consumes the separately published Shared artifact; this Core
change does not build or pin that artifact in Core UI.
See [model selection](llm.md#модель-вызывается-как-cli-а-не-по-api).

## AI Studio skill consumer contract

Use the [skill preview](protocol.md#skill-proposals-and-moderation) to show
the generated method and audience before manual submission. Pass the exact
text back with the owner's decisions. Use the submission ID for moderation
and the private proposal ID for source history.

## AI Studio scenario consumer contract

A run may return HTTP 409 with `studio_quarantined` even after the library
loaded successfully. Core checks dependencies at execution time. Admins can
inspect [affected versions and replacements](protocol.md#studio-item-quarantine).

The [scenario API](protocol.md#ai-studio-scenario-rest) supplies a compact
`scenario` summary on catalog items. A null `latest` means there is no run
for this revision. Older runs remain available in the library. Pass the
current composer text as `currentDraft` when preparing a draft. The response
contains editable text and does not send a message. For cart playback the
consumer provides an isolated session and can pause before each action
through the optional presentation callback.

## Current Core consumer contracts

For [Studio item trust](protocol.md#studio-item-trust), use `reports` to
present compatible contexts. A top-level `select_context` action requires
choosing a report before presenting a score. A null community assessment
does not distinguish a small group from missing evidence. The server returns
`independent_check` when more verification is needed.

Read `Conversation.costUsd` together with `costStatus`. A `partial` value
is a lower bound covering only priced AI turns, including a possible zero.
Only `known` represents a complete total. For `unknown`, Core returns null.

Machine lists and the live `agents` frame carry an optional `updateStatus`.
Clients can show reported phases and use the message for rollback or failure
details. Older agents may only report an outcome. A matching online version
does not establish that the previous worker stopped.

When a question form is submitted, Core UI keeps the original assistant message ID
across retries and sends it as `answerQuestionId` together with the saved reply
ID. A queue snapshot never automatically triggers Send now for that form. See
[queue admission](server-internals.md#queue-controls-and-user-input-gates).

Core can return `assistantMode: 'operator'`. Selecting it requires the current
Identity admin role. Clients should retain the returned Storage reference
for each attachment. Chat titles are display labels and can change without
changing the conversation ID or machine binding.

Core sends `stopped` and `costPending` in assistant message metadata. On a
model API stand it also persists an empty stopped answer when Stop precedes the
first text delta; prompt history ignores that empty row. Reconnect restores
queued/failed turns for Make, Kanban and Reader scopes as well as ordinary Chat.
The text-only instruction split preserves combined prompt diagnostics and their
character count; these backend contracts do not publish a new UI archive.

Core now exposes the [model API](llm.md#api-моделей), but token creation UI is
owned by Identity/Core UI. This backend change does not publish a new UI artifact.
The personal usage response includes a per-token settlement breakdown; models
tokens themselves cannot access that endpoint.

The chat REST branch action returns the active message history and broadcasts
`chat.history`. Core projects each message through `clientMessage` before
delivery. Assistant configuration includes Required inheritance and Chat versus
Workspace/Make/Console modes; disabled MCP families are omitted from turn
assembly, and individual KB tools are checked at invocation.

Module details: `core-ui:README.md`
Module details: `web-reader:README.md`
Module details: `playwright-reader:README.md`
Module details: `make:README.md`
Module details: `ui:README.md`
Module details: `kanban:README.md`
Module details: `image-studio:README.md`

## Active chat branches and Make windows

Core publishes `chat.history` with the complete active message path after an
edit/retry/select branch mutation; consumers replace that conversation's displayed
history. Alternatives carry `Message.branch` navigation metadata. Core strips
service-only metadata from the broadcast.

Make's window controls live in its owner UI. Core provides authorized lifecycle
RPCs and recovery intent, described in
[Make browser integration](features/make-browser.md#stand-window-recovery);
a saved window role alone is not a live-session signal.

### editor-preview-ui

For “How does a Make window recover after browser-runner restarts?”, distinguish
persisted `roles.window` and `makeBrowserSessionId` from a live session. Core's
status callback returns false unless the runner reports `state: ready`, including
connection errors. Core passes the saved URL into the authorized Reader target;
see [Reader recovery and release boundary](features/playwright-reader.md#shared-service).
The Make owner UI owns panel-open checks, command-error refresh and reacting to
assistant role changes. Those UI triggers and the “window closed” rendering are
not verified in this Core merge or its installed Make 1.8.33 artifact. Consult
`make:editor-preview-ui.md` before asserting their exact behavior; this Core RPC
change does not itself publish an updated frontend.

## Admin storage quota consumer boundary

Core exposes the quota override and storage usage through `AdminUserInfo` and
registers `admin:setUserStorageQuota` in Shared IPC. The Core UI field and
renderer bridge wiring are a separate owner change after contract publication;
this API change does not update the pinned UI artifact. See
[the admin contract](protocol.md#admin-storage-quota-contract).

## Core chat file backend contract

Generated files arrive in the saved assistant message's `attachments`, including
on history reload. Core UI uses each `storage` reference to retrieve previews
and downloads independently of the answer text. The UI implementation belongs
to `sislexa-core-ui`.

The Core endpoint supports raw/multipart uploads in addition to legacy
JSON/base64; [the protocol](protocol.md#core-file-storage-and-chat-settings)
defines metadata and limits. The switch in Core UI remains owner work: this
server change modifies no UI artifact, renderer bridge or attachment response.

Core принимает настройку `chatFilesBackend: machine | storage` (по умолчанию
`storage`; `machine` — только явный выбор) и возвращает `UploadInfo.storage` при загрузке через включённый сервис.
Это серверный контракт; элементы выбора backend и отображение вложений принадлежат
UI owner. Изменение FS-2 не обновляет закреплённый UI-артефакт.

## Thin-client stand preview without a Core cookie

Core's `apps/server/src/standProxy.ts` accepts server-held full API/session
Bearer credentials for protected lease HTTP requests and WebSocket upgrades.
The access response remains `{url, expiresAt}` and does not embed credentials.
Opening that URL directly in an iframe without a Core cookie or Authorization
still returns 401; the Core change alone does not give the browser a session.
A backend can supply Authorization on the browser's behalf; Core consumes it
before forwarding to the stand. Preserve the lease's `sxs_<leaseKey>_` cookies
and stand CSRF flow described in [standProxy](server-internals.md#dev-stand-access-proxy).

The thin-client implementation is owned by Core UI. This Core checkout contains
neither `apps/thin-client` nor its `server.test.mjs`; local URL rewriting in JSON
or WS, local listener ports and Docker port publication cannot be verified here.
Likewise, `App.tsx`, `runtime.logout` and configured-token versus captured-session
logout handling belong to the owner's `shell-and-routes` topic. This Core patch
changes no logout route and does not establish those client behaviors.

## Core UI owner and consumer boundary

`scripts/core-contracts-release.mjs` accepts Identity 1.6.4 in the committed
lockfile and keeps the reviewed range `>=1.4.2 <1.7.0` in Shared provenance.
This packaging change leaves Core UI at 1.5.146.

Core exposes message branching through `REST.messageBranch` and the
`messages:branch` IPC contract (`edit | retry | select`). The REST handler
returns the projected active history and publishes `chat.history`; service data
is stripped from every returned message. `ChatRepo.branchMessage` checks
ownership, changes sibling selection transactionally and clears the saved
Claude session before returning history. UI rendering remains owner code.

The browser client, Desktop renderer, shell, chat, projects, operations and administration views are owned by [`sislex/sislexa-core-ui`](https://github.com/sislex/sislexa-core-ui). Core has no UI source workspaces or internal frontend unit tests. Historical `packages/ui`, feature-package and `apps/web` paths below refer to that owner repository.

Core consumes `@sislexa/core-ui` as an immutable archive. `scripts/core-ui-artifact.mjs` validates source provenance, API compatibility and every static asset hash. The Core Docker build verifies the archive and serves its `web` directory; it does not compile React or Storybook. The owner publishes its browser, renderer and Storybook outputs together. UI Kit/Foundation remain independent dependencies owned by `sielexa-ui`.

### Attachment viewer chunk boundary

In the Core UI owner, `packages/ui/src/modules/chat/components/StorageAttachment.tsx` no longer synchronously imports the document and spreadsheet viewer graph. It dynamically imports the public `packages/ui/src/modules/shell/public/components/FileViewer.ts` entry only after a stored attachment is opened by its name or thumbnail. That public entry remains the supported boundary: it exports `FileViewer` and brings the storage workspace stylesheet into the same lazy chunk, while the implementation stays under Shell storage.

While that chunk loads, the attachment keeps a dismissible dialog with an announced skeleton; Escape can close it before the import settles. A failed import renders a retry action, and retry starts a new import attempt. Thumbnail loading and direct download do not load the viewer, folder browsing continues to use the same `FileViewer`, and Storage references remain authoritative. The verified owner production report at `artifacts/frontend-quality/report.json` records the `index-` chunk at 911278 bytes against the unchanged 913000-byte budget.

The owner now groups composition views/tests under `packages/ui/src/modules/`
(Shell, Chat, Projects, Operations, Admin), with explicit public screen entries.
Portable packages expose separate contract/store/route exports. Common runtime,
transport and styles remain composition infrastructure. Local edit gates run
complete selected groups plus Shell integration; detailed timings and selection
examples live in the owner's `docs/kb/ui.md` and `docs/benchmarks/`.

Core also supports browser-only releases through `apps/server/src/browserUi/`. A browser
manifest records clean source provenance, explicit Core API/host version ranges
and every asset hash. `GET /ui/runtime.json` advertises the running Core API and
host versions plus effective/configured activation generations. A versioned
`/ui/releases/<version>-<full-sha>/` asset base keeps old-tab imports valid after
activation. Root HTML uses `no-store`; immutable asset responses use one-year
caching. Unknown versioned assets return 404, never SPA HTML. API, authentication,
Recorder and product panel routing remain separate. See `deploy.md` for rollout
and recovery commands. The bundled package remains the fallback and is still
verified during a Core image build.

Core publishes `@voicechat/shared` contracts with `build:core-contracts -- --version <version> --commit <full SHA>`. This exporter reads committed files and locked peer versions, excludes internal tests and records the source SHA. UI installs the contract archive without a Core checkout. Legacy published `@shared/*` imports resolve to that installed contract, not sibling source.

Conversation groups follow the same owner boundary: Core owns contracts, transport and persistence, while `sislexa-core-ui` owns the responsive rail, store and component QA. The complete server semantics are documented in [conversation-groups.md](conversation-groups.md).


## Story ownership after repository extraction

Product story discovery and accessibility checks run in the Make, Image Studio,
Web Reader, Playwright Reader and Identity repositories. Their UI workspace
`stories.a11y.dom.test.tsx` composes all local stories with UI providers and uses
the shared axe serious/critical policy. Core UI's Storybook and axe shards run in `sislexa-core-ui` and include
its composition modules; Core has no local React/Storybook source workspaces.
Core UI-owned examples may embed public external widgets and load their styles.
See `testing-operations.md` for browser-test transfer and remaining extraction work.
## External UI library ownership

The authoritative UI Kit/Foundation source and internal test suites are in
[`sislex/sielexa-ui`](https://github.com/sislex/sielexa-ui), released together as
v1.0.2 (UI Kit 0.1.3, UI Foundation 0.1.5). Core installs immutable archives and
has no corresponding source workspaces. Historical paths below identify owner
package paths, not editable Core directories. Use the public package exports for
styles, helpers and runtime ports; never reach through a relative sibling path.

Primitive stories, reduced-motion/focus/touch-size assertions and the Foundation
preference registry checks belong to the UI repository. The Core Skeleton story
retains only its real TaskCard comparison. Core preference checks inspect Core
source; Core stylesheet checks use public CSS exports to verify product integration.
The owner release makes automatic JSX explicit in public TSX files because
consumer dependency optimizers do not inherit the library repository tsconfig.
A standalone packed-consumer render check is part of the owner gate.
Profile/session breakpoint tests live in Identity (PR #6). Core has no local
copies of these assertions. Identity is consumed directly through its public
exports; owner checks run only in Identity. UI Kit/Foundation checks likewise run only
in the UI owner repository.

## Независимые артефакты продуктовых панелей

Make and Reader panels are owner-built artifacts. Core's frontend preparation
verifies their public manifest, source metadata and integrity without rebuilding
them. Owner stories/axe suites run only in their repositories; the Core UI owner's story
matrix covers host modules and examples composing public owner widgets.

Реальный `App.tsx` подключает четыре панели через `createApplicationPanel`, включая
surface `shared` у Make; их исходники не импортируются в bundle оболочки.
`installRemoteBridges` на web и desktop настраивает один `applicationHost` адресом
HTTP-сервера. Он читает `/applications/<id>/manifest.json`, проверяет диапазон host
API, загружает JS/CSS по SRI и сверяет регистрацию версии/SHA. React, UI-kit и общие
реестры команд/маршрута предоставляет оболочка: второго контекста React нет.
Ошибка загрузки или render одной панели показывает локальный повтор и сохраняет чат.

IIFE/CSS получают hashed имена и SHA-384 integrity. Ссылка на manifest
не кешируется; старые assets самостоятельного контейнера сохраняются в его
собственном `VC_DATA_DIR/assets`, чтобы открытые вкладки переживали замену версии.
Автоматического GC этого кеша нет; при очистке учитывают живые вкладки и окно rollback.

In development, Core resolves the installed owner frontend artifacts.
`dev:web` verifies them, serves `@sislexa/core-ui/web` and starts the Core UI proxy;
source editing and HMR run in the corresponding owner repository. На площадке
`VC_APPLICATION_FRONTENDS` — JSON-карта id → URL своих статических контейнеров;
ядро раздаёт их через тот же `/applications` gateway.
Core validates every configured frontend ID against `APPLICATION_CATALOG` before
filtering sources, so an unknown ID throws even when no deployment application is
enabled. An override is retained when the frontend ID itself or an application
listed in that frontend's `runtimeDependencies` is enabled and local in the
deployment. Thus `make-ui` follows `make`, `web-reader-ui` follows `web-reader`,
`playwright-reader-ui` follows `playwright-reader`, and `image-studio-ui` follows
`image-studio`. Disabled or external owners do not activate these source overrides.

Production additionally prefers pinned owner archives (frontend catalog entries
with `external.package`) over `VC_APPLICATION_FRONTENDS`. Only
`VC_APPLICATION_FRONTENDS_OVERRIDE=1` explicitly enables their overrides when
`NODE_ENV=production`; other values do not. Development keeps local working-copy
overrides. Frontends without a pinned owner package still accept configured
sources. A missing or broken installed pinned artifact returns an error rather
than silently switching to a container.
This prevents the SISL-10804 regression reported on 2026-10-31: retaining local
owner overrides also allowed old production Reader containers to supersede the
release's pinned archives. The policy applies equally to manifests and assets.
At startup the gateway logs each frontend's selected `pinned` or `override`
source and the validated manifest's version/commit; unavailable or invalid
manifests log null metadata and `manifest_unavailable` without preventing boot.
Manifest UI versions can differ from the npm owner package version.
The registration and manifest proxy behavior is covered by
`apps/server/src/deploymentApplications.server.test.ts`. Пустая карта сохраняет
локальный fallback общего Docker-образа; неизвестное приложение/путь не получает SPA.
При сборке вне Git локальный manifest явно имеет `development:true, commit:null`;
OCI-выпуск приложения требует настоящий полный SHA.

Сценарии SRI/смены версии, четырёх реальных панелей, Desktop URL и Monaco находятся
в `e2e/applicationFrontend.e2e.test.ts`. Для публикации UI используются те же
catalog/build/matrix/deploy инструменты, что у backend: [релизы](features/releases.md).

### UI performance telemetry (CHAT-469)

The technical contract/policy is `packages/shared/src/uiPerformance.ts`; the
collector is `packages/ui/src/lib/uiPerformance.ts`. It is separate from
`chatDiagnostics` and sends no diagnostic text. Durations are milliseconds
from one context's `performance.now()`:

| Metric | Start | End | Applicability |
| --- | --- | --- | --- |
| shell_interactive | App module initialization | Authenticated shell with loaded settings and onboarding complete, installed handlers, next frame | Main shell |
| chat_ready | Route layout effect | ChatColumn commit with settings/index ready, requested chat selected and message loading complete, next frame | Chat route |
| account_ready | Route layout effect | AccountPage profile and required tab resources loaded without errors, next frame | Account route |
| board_ready | Route layout effect | ProjectBoard data present, loading false, no error, next frame | Board route |
| message_first_token | Synchronous chat-store acceptance before persistence/network | ChatColumn commits nonempty streaming text or a new AI message, next frame | Text, retry, voice and queued sends |
| message_first_audio | Same accepted-send event | TTS source started and running AudioContext output clock advances | Actual audio; disabled, absent or blocked playback creates no sample |

Cold is the first start of a metric family/normalized screen in a collector
context, warm is a later start. A new document creates a new context. Route
values are only `shell|chat|account|board`, never actual URLs. Platform is
`desktop` for the desktop host, `mobile` for mobile browser user agents, else
`web`; viewport size does not identify desktop. Release commit comes from
`app:ping`, with `unknown` before/unless available.

Message observations remain provisional until generation and playback finish.
Cancellation, interrupted responses, route departure and hidden tabs discard
pending observations; queued sends retain their acceptance time. Local operation
keys never enter payloads. Spans over five minutes are dropped. Missing events
never produce zero; genuine zero durations are valid.

Authenticated `POST /api/ui-performance` accepts at most 32 samples/16 KiB,
rejects extra fields, invalid numbers and metric/route mismatches, and caps ingress
at 600 requests/minute/process. `POST /api/ui-performance/report` uses the
existing administrative permission. The collector keeps at most 32 completed
samples, sends every five seconds with a three-second timeout, and does not retry.
Offline samples expire five minutes after their measured event. Delivery failures
do not log payloads or transport errors. Random batch nonces only deduplicate
delivery; storage has no user, conversation or message association.

Storage is process-local: seven days, 100,000 observations/deduplication entries,
64 release values; restart clears it. Server receipt defines half-open report
periods `[from,to)`; offline delivery belongs to its receipt period. Client and
server wall clocks are never subtracted. Reports allow up to 168 buckets/seven
days and metric/platform/lifecycle/route/version filters. p50/p95 use nearest rank
on raw durations, never averaged percentiles. Count includes only valid filtered
observations. Empty percentiles are null; counts below 20 are insufficient.

`performance:release-check` requires `RELEASE_HEALTH_URL` and full
`RELEASE_COMMIT`, runs gate:fast and checks the health endpoint's exact commit.
It never merges/deploys; the release workflow owns deployment and this check.

## Свои данные: `/api/me/profile` и `/api/me/security`

Страница «Мой аккаунт» доступна любой роли, включая `observer`, и роль-гейта у
неё нет: это данные о себе. Весь префикс `/api/admin/` закрыт привилегией
`users:manage` (`auth.ts:130`), поэтому личные роуты живут вне его: `GET
/api/me/profile` (профиль + машины с живым статусом) и `GET /api/me/security`
(свой журнал). Имени пользователя в пути нет физически — оно берётся из сессии,
подставить чужое некуда. Мутаций `/api/me/*` нет: смена роли, блокировка,
удаление и лимит остаются под `requireAdmin`.

`AdminUserInfo` теперь расширяет `UserProfileInfo`, поэтому обе страницы
принимают один и тот же тип. В нём же `lastSeenAt`/`liveSessions` — метрика
«активны сейчас» считается по последней активности живых сессий с общим порогом
`ACTIVE_WINDOW_MS` (5 минут): `touchSession` обновляет `last_seen` не чаще раза
в минуту, и окно меньше двух минут давало бы ложные «офлайн».

## Формат дат живёт в `@voicechat/shared`

`formatDate`/`formatDateTime`/`isoDate` переехали из `packages/ui/src/lib` в
`packages/shared/src/dateFormat.ts`: ими пользуется и `@voicechat/admin-app`,
который импортировать `@voicechat/ui` не может — тот сам от него зависит. В
`ui/src/lib/dateFormat.ts` остался тонкий реэкспорт. В дашборде админки даты
показывались как `8/28/2026` (локаль браузера), теперь — `28.08.2026`.

## Логи показывают цвет, а не escape-последовательности

`npm`, `vitest` и `tsc` печатают цвет ANSI-последовательностями SGR. Лента шага, merge-терминал и консоль рана выводили их как есть, и каждая строка начиналась с `ESC[1mESC[32m✓ESC[0m`. Разбор — чистая функция `parseAnsi` в `@shared/ansi` (плюс `stripAnsi`/`hasAnsi`). Поддерживается только SGR: перемещение курсора, очистка экрана и OSC-ссылки вырезаются — в статичном логе им нечего делать.

**Грабли на разборе:** `parseAnsi` крутит `exec` в цикле по глобальной регулярке, а `stripAnsi` внутри того же цикла зовёт `replace` — и `replace` обнуляет `lastIndex` общего экземпляра. С одной регуляркой на двоих разбор уходил в бесконечный цикл и вешал весь прогон тестов пакета без единой строки вывода. Поэтому в `parseAnsi` своя копия: `new RegExp(SGR.source, 'g')`.

## Вкладки «Настройки» и QA: подписи и состояния

Статусы QA-ранов подписывают карты из `@shared/qa`: `QA_STAGE_RUN_STATUS_LABELS` (этапный ран), `QA_RUN_STATUS_LABELS` (`ComponentQaRunStatus` и `IntegrationTestRunStatus` — один и тот же набор) и `QA_STEP_STATUS_LABELS` (команда или сценарий внутри рана). Карты полные по типу, поэтому новый статус контракта не собирается без перевода. До них панели печатали сырые `passed`, `gate_failed`, `blocked` вперемешку с русским текстом.
