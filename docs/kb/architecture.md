---
updated: 2026-12-25
checked: a7cbda58d
title: Архитектура: кто с кем разговаривает
areas:
  - apps/server/src/github
  - packages/file-storage
  - packages/shared/src/applicationCatalog.ts
  - scripts/affected-check.mjs
  - deploy/compose.file-storage.example.yml
  - apps/server/src/playwrightReaderBridge
  - apps/server/src/server.ts
  - apps/server/src/makeBridge/machineWindowRunner.ts
  - apps/server/src/llm
  - apps/server/src/kanban
  - apps/server/src/kanbanBridge
  - package.json
  - apps/server/src/session.ts
  - apps/server/src/turns.ts
---

# Архитектура: кто с кем разговаривает

Turn diagnostics belong to Core. The owner-only context quality route reads
model stages and retained snapshots through the chat repository. It does not
contact the runner or start another turn. See [server internals](server-internals.md).

## Studio runtime ownership

Core owns built-in text registry, revision persistence and administrator REST
mutations. Shared owns the wire types; Core UI owns the Library/editor screen.
The turn manager loads one effective text set per attempt, pins Core MCP
descriptions to it and records source revisions in snapshots. Source text does
not replace tool admission or parameter schemas. See
[runtime and snapshots](server-internals.md#built-in-text-runtime).

## Make Desktop distribution boundary

Core owns the authenticated release adapter and Shared wire contract for
`sislex/make-desktop`. The Electron owner owns platform packaging and updater
lifecycle; Core only retrieves private release metadata/assets and proxies them.
See [client distribution](clients.md#make-desktop-release-distribution).

## GitHub access for Make

Core also injects the same `GithubService` into `UserStands`. The stand's
machine runs Git and the local checks. Core creates or reuses the pull request,
checks its head and targets dev through the GitHub API. See
[User stands](server-internals.md#user-stands-make-stands-library).

Core wires `GithubService` to `db.github`, authenticated personal REST routes,
`LocalMakeCore` and `MachinesService`. Repository creation and Pages requests
run in Core; Git execution is relayed to the user's authorized agent. Make uses
its conversation ID as `projectRef`; Core allocates that conversation through an
idempotent Make RPC and stores the binding in conversation-backed GitHub tables.
It does not allocate a separate Core project. Installation tokens are cached only
inside the Core GithubService instance; agents receive per-command credentials,
not the App private key. Sislexa access verification obtains an App installation
token and reports the organization, rather than calling the personal `/user` API.
Token
persistence and the internal credential boundary are described in
[data and access](data-auth.md#github-access) and
[transport](protocol.md#github-access).

For workflow-built Pages, Core queries the latest `pages.yml` workflow run.
Publishing an already enabled site dispatches that workflow on the repository's
default branch; repository-scoped App tokens include `actions: write`.
See [Pages transport](protocol.md#github-access).

## Chat access to local stands

The chat MCP uses the existing agent command channel to discover and control
[local stands](machines.md#local-stands-in-chat). The agent queries the development
Core over loopback. This keeps the stand database and service credential local.

## User-machine browser windows

The [machine screen API](machines.md#remote-screen-and-browser) uses the
existing agent command channel. Core authorizes the operation and relays the
result. The agent receives the notification text on registration and policy
updates while access is enabled.

Core owns headed-window preparation and relay routing; the Agent owns runner installation and supervision. `server.ts` composes `WindowPreparation`, the machine service and `MachineWindowRunners`; Playwright Reader still talks to its server runner, which delegates the session upstream to the selected machine. See [the complete lifecycle](features/make-browser.md#headed-windows-on-the-users-machine).

The descriptor originates in Playwright Reader's browser-runner
`apps/browser-runner/src/machineMode.ts`, not in Core. Only a release running
from `~/.sislexa/browser-runner/<version>` with matching `.installed.json`
and `package.json` versions publishes `~/.sislexa/browser-window-runner.json`.
The Agent creates that installation marker after dependency/browser installation.
Headed dev and stand processes do not publish a user-wide descriptor.

Core's `makeBridge/machineWindowRunner.ts` requires the announced version and
installationPath to match that directory under the agent-reported home, reads
the matching installation marker through the agent, and checks authenticated
health. When VC_BROWSER_WINDOW_RUNNER_VERSION is configured, it must also match.
Legacy port/token-only announcements are ignored, allowing normal preparation
to run. Rollout requires a new runner version/archive in Core's release configuration:
the Agent reuses an installed version and does not reinstall it from a replaced URL.
These checks identify an installation; they are not a cryptographic
signature against processes running as the same OS user.

## Model API stand boundary

For text-only Model API chat with managed billing, Core measures spend per
login from the usage report. The turn manager checks daily, weekly and monthly
budgets before starting a turn and guards against overlapping checks for the
same login. A failed limit check keeps a queued request available for retry.
Test tariff overrides additionally require `SISLEXA_TEST_TARIFFS=1`, a
non-production environment and `HOST=127.0.0.1`.

Core passes account and conversation preferences to `answerPreferences` unless
the turn is delegated or personalization is disabled. The instruction laboratory
uses the same turn manager and receives runner failures through `onTurnError`.
Lab rehearsals add `rehearsal=1` to the Kanban MCP URL.

Remote MCP and the operator use the conversation ID to look up the run variant.
Only its explicit non-production `execTarget` can authorize shell execution in a rehearsal.

Tool-free turns separate Core instructions into `LlmRequest.systemPrompt` while
conversation history stays in `prompt`. The HTTP client falls back to the combined
prompt for endpoints without separate instruction support. It negotiates replacement
of Claude's built-in instructions separately for eligible text-only turns and
summaries. This preserves the
stand/upstream ownership boundary; see
[instruction transport](llm.md#text-only-claude-turns-never-resume).

A portable stand can consume the production Core model API without a local LLM
Runner. The stand's `VC_CHAT_MODEL_API` mode disables local chat accounting;
the upstream Core bills the API token owner. Workspace tools are suppressed when
tool transit is unavailable or `VC_CHAT_TEXT_ONLY` is enabled.
With Storage and live transit, even an empty Chat conversation can use
[conversation file tools](llm.md#storage-backed-chat-attachments) to list,
read and create files and generate PNG images.
Storage authorization stays with the consuming Core.
[Web](llm.md#web-tools-in-chat-turns) is a separate opt-in. The provider
owns the Web grant, service credentials, call limits and search accounting.
See [consumer configuration](llm.md#local-stand-consumer-mode).

While the provider relays tool calls (`VC_MODEL_API_TOOL_TRANSIT` there), the stand keeps workspace
tool assembly: its own MCP endpoints and machines serve the model through the
[tool transit](llm.md#tool-transit-the-application-keeps-its-own-tools).
The transit client uses heartbeat liveness and reconnects stale connections.
A run refused before execution with HTTP 409 `tool_transit_unavailable` may be
resent once after reconnecting and declaring its tools again; failure to restore
the declaration fails the run rather than sending it without tools.

## Local model CLI connection boundary

`npm run model:login` runs the dependency-free `scripts/model-login.mjs` on
the user's machine. It configures Claude and Codex to call Core's provider proxy,
after checking authenticated health and the requested provider capability.
The command owns local settings, private shared token storage and reversible
login/logout state; it neither installs a runner nor implements provider routes.
Subscription credentials remain owned by the CLIs. See
[CLI authentication](llm.md#local-cli-authentication-subscription-or-sislexa-core).

## Speech API boundary

Core registers a separate opt-in speech HTTP/WebSocket proxy and advertises
healthy, tariff-allowed kinds in model health. Consumers use Core's speech base
URLs and models/full API tokens; runner service credentials stay on the provider.
Speech engine execution remains in the Voice owner. See
[speech API](stt-tts.md#speech-api-proxy).

## Public model execution boundary

Core exposes the authenticated, billed runner subset at `/api/model-runner/v1/`.
`server.ts` registers its scope guard before the generic Identity guard and wires
the routes to the existing remote LLM clients and ChatAccounting. The private
runner remains behind Core; callers cannot supply machine or MCP authority of the provider. With the
tool transit enabled a caller may declare its own MCP endpoints, which the provider only relays.
The separate opt-in raw provider boundary lets a machine-local CLI send HTTP
through `routes/modelProvider.ts`; execution tools stay on that machine. Core
checks token authority and Billing admission, forwards to the configured private
runner and settles observed usage through the same token-attributed outbox.
See [model API](llm.md#api-моделей) and [token authority](agent-api-access.md#api-моделей).

Module details: `voice:README.md`

Module details: `playwright-reader:README.md`
Module details: `core-ui:README.md`

## Make window lifecycle boundary

Core owns window authorization, browser binding and the authorized Reader model
target. Make owns the persisted stand role and assistant lifecycle tool; Reader
and browser-runner own the live Chromium session and recovery. A stored binding
does not establish session readiness. See
[Make window recovery](features/make-browser.md#stand-window-recovery).

## Clean stand database ownership

Core owns `fixtures/stand/seed.sql` and the `stand:seed:refresh` command.
The generator initializes `VoiceChatDb` in a new temporary PostgreSQL database,
including service tables created by Core, then provisions users through Identity.
It does not copy production data or initialize separate owner-service databases.
Identity creates the required personal tenants; the fixture adds one team space.
The launcher consumes plain SQL at this path and is maintained separately.
See [refresh and restore instructions](deploy.md#clean-stand-database-fixture).

## Portable development checkout

`npm run stand:create` uses the current Core checkout and keeps independent
owner repositories on `dev` under `.stand/repos`. Billing and Analytics support
the basic Identity/Core/Core UI/Kanban/Make profile; `--full` adds the other local
services. These clones are runtime development state, not Core workspaces or
release artifacts. The affected-package planner ignores `.stand/` paths. See
[stand setup](deploy.md#стенд-за-3-шага) for configuration and lifecycle commands.

## Turn context and Make browser composition

When `VC_USER_MEMORY=1`, Core selects authorized facts at dispatch after
recording the request snapshot. The [memory rules](server-internals.md#user-memory)
exclude delegation, replay, isolated laboratory runs and turns with
personalization disabled. The memory repository records which revisions a turn
used so it can remove both kinds of replay snapshot when a fact is suspended
or erased. Database readiness includes replay of the deletion journal.
The dispatch path reads the user's memory settings first. With use and
recording paused, neither dispatch nor the background extraction helper
accesses the fact repository.

`session.ts` forwards a validated optional dispatch recheck from the turn request. Studio cart planning uses its own REST handler and does not add a dispatcher call to a chat turn.

Core enforces [Studio quarantine](protocol.md#studio-item-quarantine) in the
turn manager for isolated runs and optionally for ordinary turns. The freshness
worker checks transitive item dependencies again before queued rechecks.

Core creates the laboratory after the turn manager. Operator tools validate
the experiment specification before starting it. The turn manager reports
failed turns to the laboratory by conversation ID. For rehearsal conversations,
it appends `rehearsal=1` to the Kanban MCP URL. Core registers the laboratory
routes and starts recovery during server initialization.

Before dispatch, `lab/effects.ts` replaces tool URLs with run-scoped grants,
uses a private working directory and clears the model session. Stage replays
run in text-only mode with tool endpoints removed. The turn diagnosis routes
read stored observations and Lab results. Confirming a finding references
an existing control run and never starts another model call.

With managed billing, text-only chat and the model API enabled together,
Core meters local usage per user. Before starting a turn it checks daily,
weekly and monthly limits and prevents concurrent starts while accounting
is pending. Non-delegated turns can use conversation preferences through
`answerPreferences` when personalization is enabled.

Core tracks [chat startup](llm.md#исполнитель-по-http-remotellmclient) in
`TurnManager`. The chat start notification and HTTP response headers can both
precede the first model event. A timeout ends the affected turn and identifies
the conversation and stage in the Core log.

When a text-only chat uses the model API with managed billing, Core measures
each user's local spend because the upstream API bills the workspace token.
The turn manager checks daily, weekly and monthly limits before dispatch.
It rejects overlapping turns for the same user while a check or turn is active.

For non-delegated turns with personalization enabled, `answerPreferences`
receives the account profile, workspace flag and conversation preferences.
Operator mode checks the user's access to the conversation's mode.
For chat image edits, the turn manager passes the original source bytes and
any available visual preview to the image generator.

The turn and the context inspector use `prompt/modeAssembly.ts` to classify
fixed rules and order blocks. The editor reuses the inspector's snapshot
without starting a model call. The same module applies required-only
context selection to personalization,
knowledge mode, MCP surfaces and custom instructions. Disabled browser, console,
Make and Kanban surfaces are not connected or advertised; individual KB tools
are passed as disabled tools. A selected embedded Make stand takes precedence
over a bound reader conversation. A separate stand window uses the bound
Playwright Reader route. Core's `openStandWindow` callback checks the reader
capability and Make conversation ownership, reuses or creates a reader
conversation, starts its browser window and persists the binding.
Core also supplies the deployment and browser-MCP availability to turn handling
and publishes branch-history updates through the user-scoped frame channel.

## Core frontend ownership

### Deployment application selection

Core reads the B01 `VC_APPLICATIONS` selector and `VC_CORE_ID` in `config.ts`.
An absent selector preserves legacy module modes. An explicit list enables only
its application IDs; `id=https://host` enables an external application. Make,
Web Reader, Playwright Reader and Image Studio accept `embedded|remote|off`;
Projects retains `remote|off`. External applications use off local adapters:
Core starts neither their module nor their UI proxy or MCP registration.
Their delegation and one-use ticket endpoints remain available.

`GET /api/system/applications` exposes the deployment manifest to authenticated
clients. Disabled application routes and external application UI prefixes return
`404 { error: 'application_disabled' }`. For `/applications/:id/*`, that request
guard compares the requested ID only with deployment application IDs; it neither
infers an owner for a frontend ID such as `make-ui` nor blocks an ID absent from
the deployment manifest.

Frontend source overrides use a separate owner-aware registration filter:
`server.ts` passes the deployment to `registerApplicationFrontends`, which
validates all configured IDs, then retains sources whose ID or catalog runtime
dependency is enabled and local. Filtering removes only the remote source choice;
the gateway can still serve the frontend's installed owner artifact fallback. See [product panel artifacts](ui.md#независимые-артефакты-продуктовых-панелей).
Core authentication intersects tenant capabilities with enabled applications;
queued turns apply the same intersection when refreshing tenant entitlements.
Voice STT/TTS capabilities belong to Chat. External applications retain tenant
capabilities but do not appear in local runner MCP inventories. Identity login
remains Core infrastructure even in a chat-only deployment.

`sislex/sislexa-core-ui` owns the Core browser client, renderer, UI modules, stories and internal UI gates. Generic UI Kit/Foundation remain in `sislex/sielexa-ui`. Core consumes a versioned static archive with source provenance and per-file hashes; there is no local compatibility workspace. API contracts remain authored in Core and are exported from an exact committed SHA for UI consumption. Changes to an owner package reach consumers only through an explicit pinned archive upgrade and compatibility checks.


## File storage service

Core's `ChatLayout` wraps both embedded and remote Storage. Core maps each
conversation to a folder in the owner's tool space and resolves old links.
The space defines the ACL. Within it, Core uses the machine layout described
in [the shared file contract](shared.md#filestorage-contract).
Storage enforces space permissions and quota. The journal lives in Core so
a restart can resume incomplete transfers.

`packages/file-storage` (`@sislexa/file-storage`) owns the Fastify blob node,
HTTP node client and coordinator library. It imports no `apps/server` code.
Its workspace is registered in the application catalog and affected-package graph.
Its public contract is `packages/shared/src/fileStorage.ts`.
`writeFile` accepts either a byte array or an async iterable. Core chat uploads
use the iterable path for raw/multipart bodies; the HTTP node client implements
`putStream` without assembling the request in Core. Blob PUTs now stream to disk
on the node as well. See [streaming and quotas](data-auth.md#file-storage-metadata-and-quotas).
Core HTTP routes, SQL persistence and health polling live in
`apps/server/src/fileStorage/`; see [Core integration](server-internals.md#core-file-storage)
and [metadata and quotas](data-auth.md#file-storage-metadata-and-quotas).
The storage is moving to the independent repository `sislex/storage`
(plan [storage-standalone-v1](../plans/storage-standalone-v1.md)); with
`VC_FILE_STORAGE_MODE=remote` Core becomes a client of that service and keeps
`/api/storage/*` as a proxy for Core UI and Make.
For owner MCP calls, Core admits a verified Make service credential together with
signed user/conversation authority before applying Storage ACLs; browser session
handling remains separate. See [Make MCP admission](data-auth.md#shared-service-rpc-and-mcp-deployment-profiles-b17).

Core's file PUT/GET routes stream bodies through the coordinator and node client.
PUT uses a raw Fastify body stream; GET sends the node response stream directly.
The node writes a temporary file through a pipeline and serves blobs with
`createReadStream`. HTTP node clients share one undici `Agent` with keep-alive
and HTTP/2 negotiation for HTTPS nodes. `VC_FILE_STORAGE_MAX_FILE_BYTES` configures
Core and node limits (default 1 GiB). The coordinator checks declared lengths
before transfer and counts streamed bytes against file, owner quota and placement
capacity limits; failed writes roll back metadata and clean up the new blob.
The compatibility `readFile` method still collects bytes; REST uses `openFile` for full and Range streams after metadata cache validation.

Thumbnail reads enforce the file's read ACL, accept PNG/JPEG/WebP/GIF sources up
to 32 MiB, and use an injected generator. Derived WebP/JPEG blobs are cached on
the source node by blob ID, size (128/256/512) and format; source cleanup also
removes these variants. Thumbnail processing explicitly collects source bytes.
Chat upload responses advertise `thumbnailAvailable` for supported image MIME types.

For shared Make, Core's authenticated browser proxy replaces browser credentials
with a Core-issued user delegation and the paired Core-to-Make service token.
Make calls Core storage with its own service credential and that delegation;
Core resolves the live user and enforces the space ACL on each operation. This
also applies to enabled local Make deployments with paired service credentials.
See [Make authorization](data-auth.md#make-service-storage-authorization).

The node's `src/node/main.ts` reads `VC_FILE_STORAGE_NODE_ID`,
`VC_FILE_STORAGE_DIR`, `VC_FILE_STORAGE_CAPACITY_BYTES` and
`VC_FILE_STORAGE_TOKEN_FILE`; `SISLEXA_COMPONENT_CONFIG` selects managed
component-runtime authorization for `file-storage.blobs`. All blob/health calls
require bearer authentication. One process exclusively owns each directory.
Validated blobs publish through temporary-file rename, capacity mutations
serialize, and startup recomputes published-blob usage. Temporary files do not
count toward logical capacity; disk exhaustion still returns `storage_full`.

`createFileStorageService` takes metadata, node clients, cached node info, owner
quota, clock and unique ID ports. `StorageMetadataStore.transaction` must
serialize quota/revision decisions across coordinators, commit atomically, roll
back failures and never retry callbacks containing node I/O.
`createMemoryMetadataStore` implements these semantics for tests.

The coordinator's `listEntries` response is sorted by path with JavaScript
`localeCompare` and no explicit locale (`packages/file-storage/src/service.ts`).
Consequently, the relative order of Latin and Cyrillic paths follows the Node.js
process locale and is not a locale-independent API guarantee; consumers and tests
that only require membership must not hard-code that cross-script order.

The coordinator's `createSpace` is the application creation boundary. For `chat`
and `make-project` it returns one canonical space for `(ownerId, kind, ref)`;
concurrent callers and chat uploads use that same idempotent path. The memory
adapter resolves the identity inside its serialized transaction. Core's SQLite
and Postgres adapter uses the uniquely indexed `storage_space_refs` mapping,
then reads the winner after an insert conflict. `listSpaces` retains legacy
duplicates but returns the registered canonical identity first for each
owner/kind/ref; without a registered identity it orders by creation time then ID.
The memory adapter retains its canonical mapping across transactions as well.
See the [compatibility and cleanup procedure](data-auth.md#idempotent-chat-and-make-spaces-sisl-808).
Quota usage includes every file in the owner's spaces, even collaborator writes.
Placement uses Shared's `pickStorageNode`; cluster capacity sums online nodes.

The coordinator's `updateSpace(userId, spaceId, { title })` checks ownership
inside the metadata transaction, rejects blank titles, trims the title and
updates `updatedAt`. It preserves the space ID, owner, kind, ref, files and
shares; write collaborators cannot rename spaces. Core exposes it through
`PATCH /api/storage/spaces/:id`, using Shared's `UpdateStorageSpaceRequest`.
Make uses this operation to synchronize its project title.

The owner-only `mergeDuplicates` operation consolidates matching chat or
make-project spaces in one metadata transaction. The survivor is selected by
file count descending, creation time ascending, then ID. Each original path
retains the entry with the newest update timestamp, then revision, with
survivor preference and space ID breaking ties. Older versions are archived
under `.duplicates/<sourceSpaceId>/` without copying or deleting blobs.
The preview exposes archive destinations and shares revoked by deleting the
duplicate spaces. Apply requires the matching snapshot token; the canonical
identity is rebound in the same transaction. See the exact request bodies,
collision handling and long-path rules in
[Core storage](server-internals.md#core-file-storage).

Core passes the same file storage service to embedded admin routes so account
administration can report storage usage. Remote admin mode retains its service
proxy; this wiring does not move storage coordination into the admin module.

Owners manage shares and spaces; read/write collaborators receive the matching
file operations. Link description and acceptance both require an authenticated
user ID, and only accepted links add access/list visibility. Access is recalculated
from current shares, so revocation is immediate. Write replacement stores a new
blob before metadata commit and deletes the previous blob afterward. Failed
post-commit cleanup invokes the optional `onCleanupError` host port; hosts must
reconcile orphan blobs after crashes or offline cleanup.

See [package usage and adapter requirements](../../packages/file-storage/README.md)
and [two-node compose example](../../deploy/compose.file-storage.example.yml).
Docker target `file-storage-node` exposes 8795; the example has independent
10 GB and 60 GB volumes and tokens. Tests cover real HTTP transport, atomic write
failure, capacity races, cross-coordinator quota/revision races and sharing.

## Direct external libraries

UI Kit (`@voicechat/ui-kit`) and UI Foundation
(`@voicechat/ui-foundation`) are maintained in
[`sislex/sielexa-ui`](https://github.com/sislex/sielexa-ui). Core installs their
immutable release archives; `vendor/ui-libraries.json` records owner commit,
SHA-256 and npm SHA-512 integrity. Their old `packages/ui-kit` and
`packages/ui-foundation` workspaces are removed. UI Foundation public runtime ports
still let the host supply one command registry to independent panels.

Core and the transitional Billing consumer import `@sislexa/sdk` directly from
its pinned archive (`package.json` records the current version). `packages/platform-sdk` no longer exists. The application
catalog retains external owner/package metadata for all three libraries, with no
local paths, workspaces or build/test tasks. An explicit Core gate request for an
external library explains which owner repository runs its gate.

Library internal tests and pure primitive stories run only in their owner. Core
checks its own stylesheet and real product compositions against public package
exports. This does not complete the remaining application adapter removals.

## Project identity

The product name is **sislexa**, written in lowercase in current product copy and
knowledge topics. The confirmed public chat domain is `sislexa.by`; its limited
application/model policy is deployment configuration, not a rename or restriction
of the full product. The existing `http://89.125.68.35/` installation remains on
its previous full-feature release and configuration. See
[deployment isolation](deploy.md#public-chat-deployment-isolation) and the
[public launch plan](../plans/public-chat-v1.md).

Existing repository paths, API/package IDs such as `voiceAIChat` and `@voicechat/*`,
and historical quoted output or commit titles retain their original spelling.
Brand copy changes do not rename those identifiers or establish a new deployment.

The proposed move to independently hosted application repositories, shared user
identity, delegated API access, and cross-application usage accounting is tracked
in the [modular platform design](../plans/sislexa-modular-platform.md). That document
distinguishes confirmed requirements from proposed mechanisms; it does not describe
an implemented migration. The first operation/usage contracts are implemented in
shared, while immutable user identity and production usage accounting remain pending. Tool extraction and component authorization are documented below.
It also proposes personal module-level consumption and
active-time analytics, with explicit attribution and overlap rules.

Historical `packages/ui`, `apps/web`, `apps/desktop` and `apps/agent` paths in
layout examples below identify their extracted owners, not local workspaces.
The current Core workspace list is in root `package.json`.

## Границы Reader-модулей

Playwright Reader's API and Chromium worker belong to `sislex/playwrightreader`.
Core imports the published module or connects remotely through
`apps/server/src/playwrightReaderBridge`; data and authorization are supplied
through `PlaywrightReaderCore`. MCP Web Reader использует
`PlaywrightReaderService`; встроенный и отдельный режимы обоих ридеров сочетаются
независимо. Подробнее — [Playwright Reader](features/playwright-reader.md).

Рабочий host загружает панели через `applicationHost.tsx`: собственные IIFE/CSS,
манифест, версия и SRI. Реализации панелей не входят в основной web bundle.

Прокси ядра сохраняет origin под `/web-recorder/`. Релизы `web-reader`, `web-reader-ui`,
`playwright-reader`, `playwright-reader-ui` и `browser-runner` независимы;
диапазоны совместимости проверяются перед deploy.

```
браузер / Electron-renderer
      │  window.api / window.claude / window.stt / ...   (формы — @shared/ipc)
      ├── web:      мосты поверх REST + WebSocket  (packages/ui/src/remote)
      └── desktop:  мосты поверх Electron IPC      (apps/desktop/src/preload)
      ▼
apps/server (Fastify)
   ├── REST /api/*      разговоры, настройки, модели, голоса, машины, админка
   ├── WS   /ws         стриминг: аудио→STT, токены LLM, WAV TTS, PTY-релей
   ├── WS   /agent      подключения компаньон-агентов (машин)
   ├── /mcp/remote-bash Remote shell, files and permitted screen and media tools
   ├── /v1/messages     входящий Anthropic-совместимый gateway
   ├── SQLite           better-sqlite3, WAL
   ├── SttClient ──────► STT Runner (WS /v1/transcribe, whisper-cli, модели)
   ├── RemoteTtsClient → Voice TTS Runner (HTTP resources + WAV)
   └── RemoteLlmClient → independent LLM Runner HTTP /v1/run
      ├──────────────► контейнер-исполнитель LLM (claude/codex CLI, NDJSON)
      │
      ▲  WebSocket, авторизация токеном машины
      │
apps/agent на машине пользователя: exec, файловые операции, PTY, телеметрия
```

## Ключевое разделение ответственности

**The renderer belongs to `sislexa-core-ui`.** Its components use host bridges;
Core defines its REST/WS and renderer-facing contracts in Shared and serves the
verified published assets. Web and Desktop use the owner's HTTP/WebSocket
integration; Electron-specific host behavior belongs to `sislex/desktop`.

**Core is the backend; clients are thin.** Core coordinates speech, storage and
model turns. The independent LLM Runner executes the model CLI through
`RemoteLlmClient` → `POST /v1/run`; Core has no local CLI fallback.
The browser sends microphone PCM and plays WAV audio.

**Ход модели живёт в разговоре, а не в соединении.** `apps/server/src/turns.ts` —
процесс-глобальный `TurnManager`: обновление страницы или обрыв сети не отменяют
генерацию, сервер сам сохраняет готовый ответ в БД, а при (пере)подключении
клиент получает снапшот незакрытых ходов (`claude.active` с накопленным
частичным текстом). Per-connection состояние (микрофон, озвучка, подписки на
tail/PTY) — в `apps/server/src/session.ts`.

**CLI execution is owned by `sislex/llm-runner`.** Core retains HTTP execution
and filesystem-history clients; profile management and process lifecycle run in
the owner service. See [LLM runners](features/llm-runners.md).

**Сборка сервера — `buildServer()` отдельно от `listen()`** (`server.ts` vs
`index.ts`), и все внешние зависимости инъектируются через `BuildOptions`
(`db`, `claude`, `codex`, `sttClient`, `ttsEngine`, `createWsHandlers`,
`sessionSecret`). Отсюда тесты через `fastify.inject()` и ws-клиент с моками
вместо реальных Whisper/CLI.

`buildServer()` creates `RemoteLlmClient` when `VC_LLM_RUNNER_URL` or a
provider-specific endpoint is configured. Otherwise `unconfiguredLlmClient()`
reports unavailable execution. Turn, prompt-suggester and KB-reranker consumers
use the same `LlmClient` interface.

## Один backend, два клиентских хоста

`apps/desktop` теперь тонкая Electron-оболочка: browser и Electron используют
одинаковые REST/WS-мосты из `@voicechat/ui`, а единственный backend находится в
`apps/server`. Main-процесс desktop управляет окном, URL сервера и режимом
компаньон-агента.

Старая `voicechat.db` используется только как источник одноразовой миграции. После
успешного логина desktop отправляет разговоры через авторизованный идемпотентный
`POST /api/migrations/desktop` и помечает URL сервера в `remote.json`. Файл БД
автоматически не удаляется; локальных STT/TTS/LLM/IPC-сервисов в desktop больше нет.

## Голосовой цикл

`idle → listening → transcribing → thinking → speaking → idle`, переходы — только
через чистый редьюсер `packages/shared/src/stateMachine.ts` (включая barge-in из
`speaking`). Голосовой стор (`packages/ui/src/store/domains/voiceStore.ts`) —
обычное замыкание с `getState/subscribe/actions/dispose`, не привязанное к React:
тестируется без DOM, React подключается через `store/react.tsx`. После CHAT-236 он
отвечает только за аудио: готовую транскрипцию он публикует событием, а разговор
создаёт и реплику сохраняет `chatStore` — их сводит `runtime/appRuntime.ts`.
The Core UI state-domain map is documented in `core-ui:README.md`.

## Tool repository ownership

Make, Playwright Reader and Web Reader have independent repositories at
`https://github.com/sislex/make`, `https://github.com/sislex/playwrightreader` and
`https://github.com/sislex/webreader`. Each owns its API, UI, contracts and tests;
Web Reader also owns the iframe recorder. Their root distribution packages are
`@sislexa/make`, `@sislexa/playwright-reader` and `@sislexa/web-reader`.

Core permits these remote archives through root `.npmrc` (`allow-remote=all`);
minimal also supplies this permission when installing independent component copies.
Install-time script permissions are explicit in Core's `package.json` `allowScripts`.
Recovery commands (`minimal:stop`, `minimal:status`) use plain Node before any
installation. See [minimal installation](deploy.md#public-minimal-build-sislexa-by).

The root `thin`, `thin:dev` and `thin:stop` commands delegate to
`scripts/thin.mjs`; the thin client and its local proxy live in the Core UI
owner repository. Core's root tooling inventory is executed by
`scripts/tooling-tests.mjs` in parallel, independently of workspace test processes.
See [tooling execution](testing-operations.md#development-and-release-scope-of-the-full-gate).

Core consumes immutable owner archives directly; the former application, UI and
contract adapters have been removed. `vendor/owner-artifacts.json` records release
commits and integrity; npm locks archive bytes. Product contract packages retain
public names such as `@voicechat/make-contracts` while their source and tests live
with the owning service. Make lint/search/model helpers and recorder protocol/
scenario helpers are no longer exported from Core Shared.

Core's frontend preparation resolves each owner's public `frontend/manifest.json`,
checks source version/commit and entry/style integrity, and consumes the built
assets unchanged. Core never compiles owner panel or recorder source. The API
serves configured frontend origins or the installed owner artifact. Local recorder
assets use the Web Reader package's public `recorder/*` export; standalone owner
development is configured by endpoint rather than a sibling checkout.

Owner implementation assertions, component stories and accessibility suites run
in the owner repository. Core keeps its own host, resource authorization and
transport integration checks and imports public fixture/client/contract exports.

Common libraries are still owned by this repository. The independent repositories
consume immutable source snapshots with version, base commit, content hash and any
source patch recorded in `dependency-snapshots.json`; they do not maintain forked
common source directories. This transitional distribution works without a private
npm registry. API peers belong to the distribution root; UI requirements belong
to each owned UI workspace, so headless API consumers do not install UI peers.

### Managed component runtime

Core and the independent Make, Playwright Reader and Web Reader services share
`@sislexa/component-runtime` as a Node library; its pure contract remains in shared.
Release-owned dependency ranges and scopes are separate from operator endpoint,
credential-file and grant settings. Static metadata/grant endpoints avoid startup
cycles; readiness and outbound calls enforce compatibility. Provider-local token
registries are separate from application data and outgoing credentials. This is
an infrastructure authorization boundary; the immutable user/delegation/billing
migration in the sislexa plan remains separate.

### Voice and Image Studio ownership

`https://github.com/sislex/voice` owns STT/TTS services and the browser microphone,
PCM, VAD and playback implementation. Core imports the published browser module
and injects host playback telemetry; speech runner and browser-audio compatibility
workspaces are removed. Chat's voice state orchestration and composer remain in the host.
Core probes both speech runners, caches availability for session admission, and
forwards retryable outage errors through its public contracts. Health recovery
requires no Core restart; see [speech availability](stt-tts.md#доступность-функций).
Default local memory thresholds do not disable configured remote speech runners;
explicit `VC_MIN_MEM_STT`/`VC_MIN_MEM_TTS` overrides still apply.
`https://github.com/sislex/image-studio` owns the Image Studio API and UI panel.
Its Core bridge retains identity, conversation and model-execution ownership.
Both repositories install independently using shared snapshots and publish source
archives with full SHA provenance. Speech/image pure wire contracts remain in shared.
See [the extraction plan](../plans/voice-image-extraction.md) for boundaries.

### Identity ownership audit

`https://github.com/sislex/identity` now owns login/registration/recovery/2FA,
account/profile/session UI, browser session transport, auth enforcement, credential
storage, personal tenant provisioning, tariff catalog/assignments and effective
product capabilities. Core supplies resource permissions, project invitations,
account report aggregation, host cache/performance hooks and desktop legacy import.
Core imports profile/session/account/browser and SQL infrastructure through
public Identity exports. Their compatibility workspaces and pure Core re-export
files are removed. Core resource authorization and database integration remain.

Browser Runner implementation and its internal suites now belong to Playwright
Reader; Core imports the worker client and integration fixtures from that owner. Core's speech session handlers own
chat stream ordering, progress broadcasts and WS translation, not recognition or
synthesis engines. `apps/login-application` is machine enrollment for the companion
agent, not user registration; it remains with machine/client infrastructure.
The LLM Runner implementation and its internal tests belong to `sislex/llm-runner`;
Core uses authenticated HTTP clients and no longer has an embedded CLI fallback.
Core retains chat, machine authorization/registry, SQL repositories and host integration. Kanban owns project workflow, CI/QA, merge, previews and release orchestration; Core connects through `kanbanBridge` with remote/off modes only. The companion runtime is owned by `sislex/agent`, and the Electron host by `sislex/desktop`. Shared UI primitives belong to `sislex/sielexa-ui`.

Kanban keeps its own copies of the CI/QA/autopilot/release repositories and writes the shared tables. Core's `db/repos/{ci,tasks,projects,qa,releases,environments}.ts` therefore keep only methods with a Core caller (readers such as board snapshots, task chat badges, run summaries, environment links/settings, the Identity hooks `attachInvitationsToNewUser`/`detachDeletedUser`/`unassignUser`); `QaRepo` is empty. Schema and tables stay. Writers that tests need to prepare Kanban-owned rows (`createCiRun`, `updateCiRun`, `updateProject`, `updateTask`, `deleteTask`, `createColumn`, `setCiLlmConfig`, `setProjectDefaultMachine`, `upsertEnvironment`, `setEnvironmentState`, `transferTenant`, `createProjectRelease`, `setProjectReleaseStatus`, `addMember`, `updateMemberRole`) are not repository methods: they live in the test-only module `apps/server/src/test/seed.ts` and are called as `dbSeed.<name>(db, ...)`. Each helper waits for `db.ready`, enters the port lane and uses the same SQL adapter, so it works on SQLite and Postgres; an unawaited call is not ordered before the next port call. Other tests seed shared tables with SQL directly. No production module imports it.

### Final removal of transitional workspaces

Repository extraction is not complete while Core still needs local compatibility
workspaces to build, run or release another application. The target is direct,
versioned client/contract dependencies and independently built service/UI artifacts.
Keep Core integration checks; run each application's internal checks in its owner
repository. Remove an adapter only after its imports, workspace lists, build/gate
configuration and release inputs have been migrated together.

The following former compatibility directories are removed:

| Owner | Removed Core directories |
| --- | --- |
| Make | `apps/make`, `packages/make-app`, `packages/make-contracts` |
| Image Studio | `apps/image-studio`, `packages/image-studio-app` |
| Playwright Reader | `apps/playwright-reader`, `apps/browser-runner`, `packages/playwright-reader-app`, `packages/playwright-reader-contracts`, `packages/browser-contracts` |
| Web Reader | `apps/web-reader`, `apps/web-recorder`, `packages/web-reader-app`, `packages/web-reader-contracts` |
| Voice | `apps/stt-runner`, `apps/tts-runner`, `packages/voice-browser` |
| Identity | `apps/identity`, `packages/identity-account`, `packages/identity-client`, `packages/identity-contracts`, `packages/identity-login`, `packages/profile-app`, `packages/sessions-app`, `packages/sessions-core`, `packages/storage-sql` |
| Billing | `apps/billing` |
| LLM Runner | `apps/llm-runner`, local CLI/auth/history forwarders |
| Agent | `apps/agent`, `apps/agent-tray`, `apps/login-application`; machine protocol and installer implementations/tests |
| Desktop | `apps/desktop`; Electron host, legacy import and packaging tests |

Identity compatibility exports under `apps/server/src/users`, SQL adapters and
`db/repos/identity.ts` are removed in favor of direct owner imports. Core's own
schema translation and resource/session integration tests remain. UI Kit,
Foundation and SDK local workspaces were removed in Core 0.1.322. The old
`external-workspace.mjs` delegation runner and its tests are no longer needed.

Core now calls configured runner APIs for execution, MCP inventory, authentication
and transcript history. Retouch processing/editor code belongs to Image Studio;
Core owns authorization, attachment access and persistence. All pure account,
session-store and player cases run in their owner repositories. Canonical consumer gates and production acceptance passed in Core 0.1.323/0.1.324;
see deploy.md for the independently pinned owner releases and runtime evidence.
See [the extraction completion plan](../plans/extraction-completion.md).


## Authorized delivery roadmap and next repositories

The owner authorized all fifteen follow-on deliverables, autonomous technical
choices, PR creation/merge, staged releases and production verification. Track
acceptance evidence in `docs/plans/sislexa-delivery-roadmap.md`; authorization is
not evidence that those features are already implemented.

The supplied `sislex/billing`, `sislex/analytics`, `sislex/sdk` and
`sislex/sielexa-ui` repositories were accessible and empty on 2026-09-20. Preserve
the exact `sielexa-ui` spelling. Billing will own transactional financial usage;
Analytics will own reporting/activity projections; SDK and UI are versioned
libraries. Existing Identity retains user/tenant identity and entitlement policy.

### Canonical product model packages

Core transport DTOs refer to public owner models: Make uses
`@voicechat/make-contracts/make`, browser and preview interactions use
`@voicechat/browser-contracts/*`, and Image Studio uses
`@voicechat/image-studio-contracts/*`. Operation context, usage and monetary
reservation contracts come from `@sislexa/sdk`. Their implementations and unit
suites are removed from Core Shared. Core retains its chat/WS/IPC transport,
resource authorization and host integration tests. Use explicit leaf imports;
re-exporting product runtime modules through the Core Shared barrel can pull
unrelated product initialization into the initial chat bundle.

Consumer validation must include a clean install of the published archives.
Owner npm workspace linking can hide an obsolete distribution peer range; owner
package gates now check that peer ranges accept the matching contract workspace
versions. Archive provenance and internal owner gates do not replace the Core
integration gate.

### Machine and Desktop artifacts

Core consumes `@sislexa/agent` and `@sislexa/agent-contracts` from the Agent owner.
The public download route serves the released bundle byte-for-byte. Desktop owns
Electron main/preload and consumes versioned Agent and Core chat-client artifacts;
Core UI publishes the renderer independently; Core verifies its pinned artifact.
Runtime requirements and source commits are recorded in each archive. Core retains
only compatibility reexports of machine contracts required by already released
consumers, plus server/host integration coverage. See [clients.md](clients.md)
for independent setup and packaging.

## Deployment profiles and shared services

`packages/shared/src/deploymentProfiles.ts` defines `APPLICATION_IDS`,
`parseApplications`, `serializeApplications`, `validateCoreId`, `DeploymentManifest`,
`EnterTicketRedeemRequest/Response`, `TrustedCoreEntry`, `CoreLimits`, `CoreUsage`
and `SharedServiceSession`. `VC_APPLICATIONS` is comma-separated `id` (local) or
`id=https://service` (external). Missing ids are disabled; an unset variable enables
all seven applications. Empty means all disabled. Invalid/duplicate ids and unsafe
external URLs fail configuration. This parser does not impose a UI policy on chat.
`VC_CORE_ID` defaults to the public URL hostname (`localhost` for local development)
and must match `^[a-z0-9][a-z0-9.-]{1,62}$`.

Builds sharing one database MUST share one `VC_CORE_ID`: shared database means shared
data. A different hostname is not a separate data boundary for that database.

`@sislexa/component-runtime` exports `TrustedCoreRegistry`. Load an array of
`{ coreId, url, credentialRef, limits? }` from JSON with `fromFile`, or use `fromEnv`
for `VC_CORE_URL` + `VC_INTERNAL_TOKEN` (optional `VC_CORE_ID`). File references are
server-side secret files; consumers may inject their own secret resolver and fetch
transport. `add`/`remove` update the live registry; `resolve(session)` returns only
public metadata. Resolve on each request, never select a core from untrusted request
URLs. `coreDataPath(root, coreId, ...segments)` rejects traversal and existing
symlinks. Keep the root and its ancestors operator-owned; this helper does not
replace race-free file creation permissions.

`CoreDelegationClient.chatSession` exchanges a delegation at the session's Core: by
default the Core-issued `session.delegation.token` from the redeemed ticket, sent with
the service credential; an explicit Identity grant passed to the constructor keeps the
user-only path without a service bearer. `connect` uses the returned scoped WS handle, sends the
existing `ClientMessage` contract and delivers `ServerMessage` notifications and
`claude.usage` billing events. Core `turns.ts` remains responsible for grant checks,
model execution, Billing admission and settlement. Service credentials never become
user credentials. `redeem()` rejects responses without a valid delegation that
outlives neither the session nor the current time (`isEnterTicketRedeemResponse`).
See data-auth.md «Core-issued ticket delegation».

Registry entries may also carry `serviceCredentialRef` (verifies Core→service calls,
`authenticateCoreRequest`) and `mcpSecretRef` (verifies per-turn MCP tokens,
`verifyCoreMcpToken`; `signCoreMcpToken` signs them in Core, which checks its own tokens with
`verifyCoreMcpTokenWithSecret`). A service serving a Core-run turn calls Core with the
application token plus that turn's MCP token in `x-sislexa-mcp-token`. `fromEnv` reads them from
`VC_CORE_SERVICE_TOKEN` and `VC_CORE_MCP_SECRET`; `resolve()` never returns refs. Core
calls its own internal RPC from a shared service with the application token plus the
ticket delegation; the method table and Core-side variables are in data-auth.md
«Shared-service RPC and MCP».

Use `registry.account(coreId, delta)` before allocating resources; all counters and
returned usage records carry `coreId`. Optional limits are `diskBytes`, `workshops`,
`machines`; a failed multi-counter update changes nothing. Release allocations with
negative deltas. Counters are process-local: owners must initialize them from their
durable resource inventory on startup and serialize allocation through the owning
service instance. `registerCoreServiceErrors` emits HTTP 409
`{ error: 'core_limit_exceeded', limit, used }`. `registerUsageRoute(app, authorize)`
exposes authenticated `GET /internal/v1/cores/:coreId/usage`; the caller supplies the
service's administrator authorization policy. Runtime registry mutations are local;
operators maintain the startup JSON separately.
