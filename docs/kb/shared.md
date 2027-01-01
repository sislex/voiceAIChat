---
updated: 2026-12-25
checked: 401762880

title: Общий пакет: типы, контракты и чистая логика
areas:
  - packages/shared/src
---

# Общий пакет: типы, контракты и чистая логика

`studioItemCard.ts` exports composition, version, diff and draft types.
`studioLearning.ts` identifies an attempt by conversation ID, turn ID and
attempt number. Both the summary and review carry `StudioOrigin[]`,
`trust: 'reference'` and `canPromoteToSystem: false`, even for confirmed results.

`studioReleases.ts` exports `STUDIO_RELEASES` and the public plan, stage, result, command, job, and release-state contracts for shared-mode change management. The plan carries the ordered candidate audience, control group, stage sizes, minimum sample, regression limits, and rollback-or-close policy. Jobs retain their assigned group, version, stage, and cycle; release state exposes stops, affected job IDs, restored versions, and Lab verification checks. `StudioCartDecision` in `studioCart.ts` optionally reports the pinned `releaseVersion`. Both modules are re-exported by `index.ts`.

`studioExperiments.ts` exports the Studio policy, trial requests and results,
diagnoses and experiment view. `StudioTrialRequest` reuses `LabVariant` and
`StageReplaySource`. `STUDIO_GOALS` lists quality, stability, costUsd,
durationMs, tokens, turns and tools. Missing measurements and deltas are null.
The same module exports `StudioTransfer` with structured `StudioSkillCall`
steps and small/local instructions. `StudioComparisonRequest` covers launches,
cancellation, publication and rollback. A trial with phase `comparison` carries
`StudioComparisonBatch` metadata. The experiment view exposes `comparisons`,
`published` and `previousEditions`. In `StudioCandidateScore`, `delta` and
`deltaBytes` compare against the paired control. Optional `suiteDelta` and
`suiteDeltaBytes` compare against the original baseline. Byte counts measure
UTF-8 extra instructions. `winnerId` is null until a candidate qualifies.
See the [HTTP contract](protocol.md#laboratory-experiments).

`studioItemCard.ts` defines item composition, dependency status, conflicts,
block previews, version history, drafts and version diffs. The package entry
point exports both Studio contracts.

`studioModePreview.ts` exports the POST path `STUDIO_MODE_PREVIEW`,
`StudioModePreviewRequest` and `StudioModePreviewResponse`. The response reuses
`ConversationContextSnapshot`. Its optional `promptPreview.orderRevision`
identifies the order separately from each block's content revision. A null
request order selects legacy assembly. An omitted order preserves the saved one.

`labAcceptance.ts` exports `LabAcceptance`, `LabAcceptanceHistory` and two pure
functions taking `{ tasks }`. Each task carries a `taskId` and its attempts.
`localShare` divides distinct IDs with a non-escalated Gemma-lane pass by all
distinct IDs, including tasks without runs. The value is null for an empty set.
`costPerSolvedTask` sums every attempt, including errors, skips and retries,
and divides by distinct IDs with any pass. A missing price makes the total
and value null. The reason is `no_successes` if no task passed, otherwise
`incomplete_cost` for an unknown total. An explicit zero price is valid.

The barrel exports `ContextQualityResponse` from `contextQuality.ts`.
`ContextCall.basis` distinguishes stream deltas, Make child calls and a stage
fallback. Input excludes cache reads and writes. `task.composition` separates
unique source size from repeated estimates, while `task.totalTokens` includes
output. `TurnSnapshotAfter.context` is optional so earlier snapshots remain
readable. See the [REST contract](protocol.md#turn-context-quality).

## CLI folder contract

`Conversation` in `types.ts` and the `conversations:setExecTarget` argument
in `ipc.ts` include the optional boolean `cliFolder`. See the
[REST setting](protocol.md#cli-folder-setting) for validation and defaults.

## Studio built-in text and snapshot contracts

Shared exports `builtinItems.ts`, `blockOrder.ts`, `dispatchDecision.ts`,
`turnStages.ts`, `turnStageSnapshot.ts`, `turnSnapshot.ts` and
`studioUsage.ts` from `src/index.ts`.

`BuiltinKind` is instruction, toolDescription, modeText or dispatcherPrompt.
`BuiltinItem` carries id, kind, source file, editable/reason, required markers,
optional toolName, numeric revision, hash and overridden. `BuiltinRevision`
adds id, revision, author, millisecond createdAt, hash, comment and nullable text:
null means reset to the source default. `BuiltinOverride` requires text and
expectedRevision, with optional comment. `BuiltinItemDetail` adds defaultText,
effective text and newest-first history. These are source contracts; exporting
them does not publish an owner artifact.

Block order contains each group exactly once with rules first.
Shared modes store order/history separately; their ordinary input rejects
`capabilities.blockOrder`, whereas laboratory capabilities accept it.
Stage observations distinguish dispatcher, assembly, model, tool and summary,
with nullable measurements, attempts, limits and optional action-claim verdicts.
Snapshot block offsets and weights are UTF-8 bytes. Whole-attempt snapshots
retain before/after, completeness, item revisions (including source builtin),
tool schemas, file hashes and order revision. Diff results distinguish unavailable
files from deletion and unavailable tool comparison from an unchanged catalog.

`claude.send` and queued payloads accept optional dispatch diagnostic options.
Studio usage separates work/lab and nullable measured costs from estimates;
builtin rows have `source: builtin`. See [HTTP contracts](protocol.md#studio-http-contracts)
and [storage](data-auth.md#studio-persistence).

`LabTask.history` in `lab.ts` holds previous `{ role: 'user' | 'ai', text: string }`
messages in chronological order. The current request stays in `prompt`.
`LAB_LIMITS.historyMessages` (30) and `LAB_LIMITS.historyMessageChars` (4000)
bound the history independently of the prompt.

The Shared barrel exports `studioItemCard.ts` for composition, dependencies,
drafts, revisions and diffs, and `studioModes.ts` for the Studio catalog,
permissions, copies, archive, comparisons and selection preview. `SharedMode.parent`
pins the source ID and version. `SharedMode.archived` and `LabRunResult.modeSnapshot`
are optional for existing records. `StudioModeEvidence` carries both mode pins,
requested and resolved models, run IDs, comparison and dependency hashes, restrictions
and the selection rule. The policy revision is independent of the mode version.

Shared exports `studioItemCard.ts` for item dependencies, composition, drafts and version comparisons. `studioCart.ts` exports `STUDIO_CART_PATH`, structured context evidence, ordered stage item IDs and the clarification, planning and verification outcomes. `studioAutonomy.ts` exports the `/api/studio/autonomy` path plus level 0–4 policies, exact commerce terms, operation commands, completed and pending state, and secret-free decision journal contracts.

Shared exports `capabilities.ts` for mode and laboratory variant drafts.
`ModeDispatcher.fastRouting` is an optional boolean. Local routing requires
both this flag and `enabled`. In `dispatchDecision.ts`, `StudioRoutingRequest`
carries preview text and optional `DispatchDecision.routing` carries the mode,
scenario, skills, tools, complexity, missing inputs, next action and reason.
Older decisions can omit this field.
Its `dispatcherPrompt` asks the dispatcher to select a scenario only for a
request to perform the whole task, leave simple questions without a scenario
and keep instructions about presentation, style and response format enabled.

`LabToolCall.rehearsed` in `lab.ts` is optional. A value of `true` marks a simulated
call in `LabRunResult.toolCalls`. Tool checks still count the call.

The skill contracts in `studioLearning.ts` use `studioSkillTerms` for the
goal, input, output, steps, tools and conditions of a `StudioSkillMethod`.
`StudioSkillRevision` carries a decision, state, reason, confirmations,
dependency revision, matches and metrics. `StudioLibrarySkill` exposes
only ID, version, method, generated text and dependency. The routing query
omits the algorithm. See [skill endpoints](protocol.md#skill-proposals-and-moderation).

## Turn inspection contracts

The barrel exports `turnStages.ts`, `turnStageSnapshot.ts`, `turnSnapshot.ts`
and `requestDiff.ts`. `TurnSnapshotBefore` carries the recorded request metadata.
`RequestDiffBlock.source` lists the ordered item IDs used for matching.
The block revision hashes those IDs and the text. Positions and byte sizes
are separate from the hash comparison. A null `changed` means that no pair
of hashes could be compared. `RequestDiffReason` constrains the reasons for
missing sources, revision changes and gaps. `toolsBasis` distinguishes live,
last observed and unavailable schemas.

The Shared barrel exports `turnDiagnosis.ts`. Its nine `TURN_DIAGNOSIS_CODES`
describe findings independently of the transport reasons in `turnStages.ts`.
`TurnDiagnosisResponse` is an array. Each finding includes a stage ID and
attempt, a normalized signal and optional numeric measurements. Confidence
is either `hypothesis` or `confirmed`. `ConfirmTurnDiagnosisRequest` takes the
ID of a Lab run. Core checks that run against the original turn.

## Studio contracts

The package entry point exports `studioItemCard.ts` for item dependencies,
composition, previews, drafts and version comparisons. `studioLearning.ts`
defines the personal, project and system knowledge scopes, revision metadata,
publication and search requests, correction links and attempt reports.
`StudioExperienceReport.analysis` contains turn and attempt references.
The corresponding examples distinguish journal evidence, independent checks
and missing verification.

## AI Studio item and scenario contracts

The package entry point exports `studioItemCard.ts` for composition, versions,
diffs and drafts, and `studioScenarios.ts` for `ScenarioSummary`,
`ScenarioLibrary` and `StudioScenarioAction`. A `ScenarioRun` captures the
example and revision used for the check. `executeStudioCart` opens one
caller-provided session, performs each action without its expected state,
copies observations and disposes the session even if presentation stops.

## Studio contracts

The barrel exports `studioItemCard.ts` for composition, dependencies, drafts and version
diffs. `studioPlan.ts` defines the separate `StudioPlan` document, import and update
requests, and remarks. Section numbers are positive integers. Task numbers are strings
such as `"1.10"` so they remain distinct from `"1.1"`. Use `STUDIO_PLAN_STATUSES` for
tasks and `STUDIO_REMARK_STATUSES` for remarks.

## Deployment application release metadata

`DeploymentApplication` in `deploymentProfiles.ts` adds optional string fields
`version`, `commit`, `releasedAt` and `updatedAt`. The last field records when this deployment started running that version. Missing metadata is omitted. Existing
application IDs, selectors, serialization and delegation contracts are unchanged.
Shared performs no filesystem lookup; the server supplies pinned owner metadata.
See [manifest sources](deploy.md#application-manifest-release-metadata).

## User memory contract

The shared barrel also exports the independent [user memory contract](server-internals.md#user-memory)
from `userMemory.ts`. `CreateMemoryFact` omits server-assigned ownership,
revision and status. Derived facts use `derivedFromId` to identify their
parent. `MemoryFactHistory` includes the revision list, while
`ForgetMemoryResult` contains affected identifiers without text.
`studioFreshness.ts` exports `STUDIO_MEMORY`, `StudioMemoryChange` and
`StudioMemoryResult`. The owner can distinguish archived and revoked facts,
inspect dependency changes and receive the fresh test report when restoring.

`MemorySettings` separates `useMemory` from `recordMemory` and includes
`excludedCategories` and `categoryRetentionMs`. `MemoryRetentionPolicy`
defines the admin cap. `MemoryFact.expiresAt` reports the effective deadline.
`GrantMemoryConsent` binds a revision, recipient project, field list and
expiry. `MemoryConsent` adds the ID, publication status and optional
`publishedFactId` and `revokedAt`.

## Queue control contracts

Both the `claude:send` IPC payload and the `claude.send` WebSocket frame accept an optional `answerQuestionId` for the assistant message that owns the form. Keep this ID separate from the user reply's `messageId`.

`protocol.ts` defines `QueueControlRequest` with read/auto/wait/approve actions
and `QueueControlState` with autoSend, waiting and optional approvalId.
The registered client frame is `claude.queue.control`; `claude.queue` carries
optional control state, and `QueuePauseReason` includes `user-input`.
`TurnMeta.userInput.answeredBy` records the admitted answer resolving a form.
`ensurePlanConfirmation` and `ensureUserInputForm` in `questions.ts` normalize
explicit terminal prose requests into questions blocks while preserving existing
forms and ignoring fenced code. See [queue persistence](data-auth.md#queue-control-persistence).

## Speech proxy contract

`protocol.ts` exports `SPEECH_RUNNER_API_PREFIX`, `SpeechProxyKind` (`stt|tts`),
`SpeechProxyCapabilities` and `SPEECH_PROXY_LIMITS` (8 connections, 120 requests
per minute, 16 MiB body/frame limit). These describe Core's proxy; Voice still
owns the runner schemas. See [speech transport](protocol.md#speech-runner-api).

## Speech error metadata

`protocol.ts` adds optional `code` and `retryable` to `CapabilityStatus` and
`stt.error` / `tts.error`; `ipc.ts` adds the same fields to speech error events.
Existing message text remains required. These additive fields do not change
message discriminants or their registries. See [voice configuration](protocol.md#voice-module-configuration).

`componentConfig.ts` validates absolute private paths using POSIX, Windows drive
and UNC syntax. It rejects relative paths, control characters and paths longer
than 4096 characters; host filesystem/ACL validation belongs to Component Runtime.

## Make Desktop release contract

`makeDesktop.ts` exports the six supported platform identifiers, their
`MakeDesktopPlatform` union, `MakeDesktopRelease` metadata and
`MAKE_DESKTOP_API`. `index.ts` re-exports them; `protocol.ts` supplies
the latest, download and update REST helpers. This is a pure transport contract;
GitHub access and release caching belong to Core's route adapter.
See [the wire API](protocol.md#make-desktop-distribution).

## GitHub and Agent compatibility contracts

The shared barrel exports `UserStandGitRequest`, `UserStandGitOperation` and
`UserStandGitResult` from `gitWorkspace.ts`. They cover local stand Git and
the [Make RPC operations](protocol.md#github-access) for syncing, pushing and
merging into dev. Core validates requests and results in `makeBridge/userStand.ts`.

The shared barrel exports `operator.ts`. Its tool policy distinguishes
`read`, `act` and `confirm`. The `operator` conversation mode is separate
from the project-level operator assistant configuration. `OPERATOR_TOOL_POLICY`
classifies both `prod_disk` (production filesystem and Docker image usage) and
`make_stands` (conversation stands and working copies) as `read`.
`release_train_resume` requires `confirm`, just like `release_train_start`.
`release_train_status` remains a `read` tool.
`stand_sync_dev` is an `act` tool. It updates Make conversation stands from
origin/dev and can restart changed stands.

The barrel also exports `machineStands.ts`. `MachineStandBinding` holds
`machineId`, `stand` and `folder`. `MachineStand` reports ports, health and Git
state. `MACHINE_STAND_POLICY` marks discovery, conversation reads and
`make_stands` as read operations. Attachment, detachment, control and
synchronization are actions. `STAND_ACTIONS` defines the launcher verbs.

`github.ts`, exported by `index.ts`, declares access metadata and write-only
token input, Make defaults, repository/Pages results, error codes, the internal
`GithubMakeCore` port, and `git.run` wire envelopes. `agentProtocol.ts` adds
these envelopes to the owner-protocol compatibility unions; `protocol.ts`
defines the three personal REST paths.
`GithubErrorCode` distinguishes `github_token_unavailable` for installation token
issuance from `repo_name_taken` for repository creation. See [GitHub errors](protocol.md#github).
The default Make template is `html`. Agent 0.28.0 / contracts 1.7 replies with
`git.result`; Core also accepts legacy `git.run.result` and `git.run.error`.
The current result carries `exitCode` (nullable on failure), stdout/stderr and
optional `agent_git_missing`, `cwd_forbidden` or `timeout`.
See [GitHub transport](protocol.md#github-access).

The Windows installer helper selects `REST.agentInstallWindowsCmd`;
`windowsInstallCommand` launches `cmd /d /c`, downloads the CMD script with
`curl.exe` and invokes it from LOCALAPPDATA. The PS1 REST constant remains for
compatibility. The barrel explicitly exports Core's REST `BrowserWindowStatus`
to disambiguate the same type name in Agent contracts 1.7.

## Browser window preparation types

`browserWindow.ts`, exported by `index.ts`, defines `BrowserWindowPreparing`, `BrowserWindowStatus`, `BrowserWindowStatusResponse` and `BrowserWindowStatusFrame`. Preparing phases are download/dependencies/browser/starting; terminal states are ready/error. The GET response additionally permits idle. `protocol.ts` owns `REST.browserWindowStatus` and the server-frame registration. See [the transport contract](protocol.md#browser-window-preparation).

## Public model API prefix

The WebSocket `claude.send` frame and `QueueTurnPayload` accept `thin?: true`.
For eligible text-only Claude requests, `LlmRequest.systemPromptMode` can be
`"replace"` when `LlmRunnerHealth.capabilities.systemPromptReplace` is true.

`llm.ts` adds optional `LlmRequest.systemPrompt` and
`LlmRunnerHealth.capabilities.systemPrompt`. The HTTP boundary validates the
instruction string at 100,000 UTF-16 code units; the frame union stays unchanged.
`types.ts` adds optional `TurnMeta.stopped` and `costPending` to distinguish
a user Stop from final settled usage. See [model transport](protocol.md#model-runner-api).

`protocol.ts` exports `MODEL_RUNNER_API_PREFIX` for Core's user-authenticated
runner subset. The existing `llm.ts` declares Core's runner wire types and parser;
the new prefix does not alter their frame shapes. See
[public transport](protocol.md#model-runner-api).

Current context contracts include `ConversationAssistantMode`,
`requiredContextItems`, configurable snapshot items and the `required` lock
reason. `contextGating.ts` applies Required inheritance before tool exclusions;
Chat mode omits workspace context. Required leaves `mcp-web` available
unless explicitly disabled. The Web request fields and `webCost` frame
are defined in `llm.ts`. See [Web tools](llm.md#web-tools-in-chat-turns).
A file-only grant can reuse `historyMcpUrl`
to list, read and create conversation files and generate images. `LlmClient.supportsInputImages` is optional,
and `LlmRunnerHealth.capabilities.inputImages` lists the provider kinds accepting
visual attachments in text-only requests. See [model runner API](protocol.md#model-runner-api).
Message branch operations use
`REST.messageBranch`; branch metadata accompanies projected messages.

`packages/shared` defines Core contracts and pure logic consumed by the server and clients. It declares explicit owner-contract dependencies in `package.json` and exports TypeScript through `src/index.ts`. Its own logic does not access DOM, network, filesystem or processes. Changes to Core public behavior start here and are implemented on both sides of the transport; extracted protocols remain owned by their published packages.

`llm.ts` — контракт LLM: `LlmRequest`/`LlmClient` (их собирает сервер) плюс
протокол исполнителя v1: тело `LlmRunBody`, кадры `LlmRunFrame`,
`parseLlmRunFrame`, `LlmRunnerHealth`, пути `LLM_RUNNER`. Он здесь именно потому,
что берегов два: промпт собирает сервер, argv по нему — `apps/llm-runner`. Рядом
`kbToolHint` в `kb.ts` — системный хинт про `mcp__kb__*` попадает в argv CLI.

## Admin storage quota fields

`AdminUserInfo` adds optional `storageQuotaBytes: number | null` and
`storageUsage: StorageUsage`. The former is the Identity override; the latter
contains current usage and effective quota when storage is enabled.
`IpcInvokeMap` and `IPC_CHANNELS` both declare `admin:setUserStorageQuota`
with `{ name, storageQuotaBytes }` and an `AdminUserInfo` result.
See [the admin API](protocol.md#admin-storage-quota-contract).

## Machine storage paths

`projects.ts` exports `recommendedMachineStoragePath(platform, homePath)` for the
platform-specific `.sislexa/storage` root. `storageRelativePath(context)` uses
forward slashes and validates each ID as a single safe segment. It returns
`projects/<projectId>`, `chats/<conversationId>` or
`projects/<projectId>/chats/<conversationId>`. The optional `folder` is
`attachments`, `artifacts` or `.generated`. Passing `relativePath` preserves
a validated existing binding. `recommendedChatStoragePath` delegates to this
function even for task contexts. The task ID does not enter the chat path.

In Core, `apps/server/src/agents/defaultStorage.ts` normalizes this recommendation
in `defaultStorageRoot`. Without a usable home directory it returns `null`.
The shared implementation lives in `packages/shared/src/projects.ts`.
`chatStorageDirectories` converts the portable path to native separators and the
three managed chat helpers append their folder to the binding. For example, an
existing `projects/p/tasks/t/chats/c` binding keeps that base after a
[machine move](machines.md#default-machine-storage-and-migration). A new task
chat in project `p` uses `projects/p/chats/c` for conversation ID `c`.
`managedChatWorkspacePaths` adds `workspace` under the project chat path.

## fileStorage contract

`recommendedMachineStoragePath` uses the platform separator to append
`.sislexa/storage` to the machine home directory. `recommendedChatStoragePath`
returns `chats/<conversationId>` for standalone chats and
`projects/<projectId>/chats/<conversationId>` for project and task chats.
IDs must be single safe path segments. The managed subdirectories are
`attachments`, `artifacts` and `.generated`. Relative paths use forward slashes.

The IPC result of `conversations:getStorage` is
`ChatStorageView | ConversationFileStorageView | null`. The Storage variant in
`projects.ts` has `backend: 'storage'`, `conversationId`, `spaceId`, `space`,
`prefix` and `entries`. Optional `legacySpaces` keeps each original space
with its own entries. A tool space has kind `chat` and ref `tool:<applicationId>`.
Use the returned paths for reads, including historical message links.

`ChatUploadMetadata`, `ChatUploadJsonRequest`, `CHAT_UPLOAD_METADATA_HEADERS`
and `MAX_CHAT_UPLOAD_BYTES` extend `src/fileStorage.ts` for chat upload request
forms. Chat attachments retain a 32 MiB decoded limit, distinct from the general
storage service's configurable file limit (1 GiB by default). `REST.uploads` documents JSON/base64, raw
bytes and one multipart file; `UploadInfo` is unchanged. Query/header precedence,
MIME inference and raw JSON disambiguation are described in
[the upload protocol](protocol.md#core-file-storage-and-chat-settings).

`MergeStorageSpacesRequest` carries optional `dryRun` and `previewToken` for
`POST STORAGE_REST.mergeDuplicates(spaceId)`. Send `{}` to preview and
`{"previewToken":"<returned token>"}` to apply; explicit `dryRun:true` always
previews. Applying without a matching token returns 409.
`MergeStorageSpacesResult` exposes `keepSpaceId`, `deleteSpaceIds`, `moves`,
`conflicts`, `revokedShareIds`, `dryRun` and `previewToken`. Move/conflict items
identify the source space and path; optional `toPath` identifies the archive
destination of an older conflicting version in the survivor. Deleted spaces'
shares are revoked, not transferred. Resolution and canonical lookup behavior
belong to the coordinator and metadata adapters; see
[Core storage](server-internals.md#core-file-storage).

`src/fileStorage.ts`, re-exported from `src/index.ts`, owns storage spaces,
entries, revisions, shares, owner usage, node health, error codes and both
`STORAGE_REST` and `FILE_STORAGE_NODE_PATHS`. The default quota is 100 MiB;
the default maximum file size is 1 GiB, configurable by hosts with
`storageMaxFileBytes` and `VC_FILE_STORAGE_MAX_FILE_BYTES`. Pure helpers normalize paths, resolve the
strongest access, check replacement-aware quotas, sum online node capacity
and select the online node with the most free space that can fit a file.

`UpdateStorageSpaceRequest` contains `title: string` for
`PATCH STORAGE_REST.space(spaceId)`. Core returns the updated `StorageSpace`.
The coordinator validates a nonblank title and checks ownership in the metadata
transaction; read/write grants do not authorize renaming. The request cannot
change the owner, kind or conversation ref. Files and shares remain attached
to the same space. See [Core storage routes](server-internals.md#core-file-storage)
and [the coordinator](architecture.md#file-storage-service).

The optional `MessageAttachment.origin` distinguishes attached and generated
files. `GeneratedChatAttachment` requires both a generated origin and a Storage
reference. `StorageEntry.labels` is an optional string array.

`MessageAttachment` and `UploadInfo` have an optional `storage: StorageFileRef`
(`spaceId`, `path`). For such an attachment the machine `path` is display-only
and `agentId` is absent. Core installs the authenticated `STORAGE_REST` routes
through `apps/server/src/fileStorage/routes.ts`; the service is enabled with
`VC_FILE_STORAGE_MODE=embedded` (default `off`). `Settings.chatFilesBackend`
accepts `machine | storage`, defaults to `storage` (only a stored `machine`
keeps files on a machine), and is validated by
`sanitizeSettingsPatch`, REST and settings persistence. See
[server internals](server-internals.md) for the runtime and chat integration.
The node/client/coordinator implementation is in `packages/file-storage`;
see [architecture](architecture.md). The application catalog registers it as
`file-storage`, with Shared and component-runtime build dependencies, node
entrypoint and `/v1/health`; only test isolation is enabled in the catalog.
The contract does not declare lifecycle event names or payloads:
`storage.file.created` and `storage.file.deleted` are neither protocol constants
nor emitted strings in the current repository. Consumers use the documented REST
surface rather than assume those event topics exist.

## Contract release diagnostics

`scripts/contracts-release.mjs` overrides an inherited
`npm_config_loglevel=silent` with npm's global `--loglevel=error`; piping stderr
alone cannot recover diagnostics npm has suppressed. Failed consumer reports
include captured stdout and stderr. Its regression builds both sides of a peer
conflict from local `file:` tarballs with an isolated empty cache in offline mode,
asserts the ERESOLVE chain, and proves processing continues by installing the
next consumer. Operational usage is in [Deploy](deploy.md#contract-pin-release).

## Current additive contracts

`LlmRequest.previewSurface` accepts `panel | chromium | make-preview`.
The additive `make-preview` value identifies the user's open Make iframe;
its `previewMcpUrl` token addresses the Make conversation. A bound browser
continues to use the Reader conversation and `panel` or `chromium`.

`ConversationSummary.source` is optional (`model | fallback`). Thread reset
persists `fallback` when model summarization is unavailable or leaves uncovered
messages; successful model summaries may omit the field. Consumers must accept
older summaries without it. See [summary reset](llm.md#session-cost-and-summary-reset).

- `threadCost.ts` owns provider-session cost estimates and `ThreadResetMode`
  (`off | hint | auto`). Conversation settings default to `hint`; the canonical
  chat handoff artifact is version 1.2.0 and includes thread-cost/reset routes.
- `stripServiceData` removes `activity` and `request` even when a size summary is
  already present. Lightweight `model`, `permissionMode` and `sessionId` remain
  available; new request metadata stores message counts/last ID rather than a
  duplicate history. Diagnostic payloads are loaded separately.
- `androidRelease.ts` validates the pinned APK manifest; `agentProtocol.ts`
  extends the owner's register frame with `supervisor: 'android'` while retaining
  the dev-process response extension.
- `RendererWidgetUiBridge.onAction` carries optional `expiresAt`, and optional
  `onExpired` supports older hosts. `EnvironmentMode` also includes `thin-client`
  and `local-stand`; this is a type contract, not proof of owner commissioning.
- Model catalog additions and fallback estimates live in `types.ts` and
  `pricing.ts`; deployed Billing prices remain independently configured.

## Карта модулей

### Agent-facing stand gateway contract

`devStand.ts` exports `DEV_GATEWAY_VERSION` (currently `1.0.0`),
`DEV_GATEWAY_HEALTH_PATH` (`/__gateway/health`), `DevGatewayHealth` and
`readDevGatewayManifest`. The stable Core CLI is
`node --import tsx scripts/dev-gateway.mjs`; `--version` needs no stand setup.
The gateway reader projects schema-1 routing fields, accepts opaque `gateway`
metadata and warns about ignored future top-level fields. Component validation
remains strict; the existing strict manifest validator is unchanged.
Health reports the manifest stand ID and per-component HTTP reachability/status,
not application readiness. See [deployment](deploy.md#dev-stand-gateway-and-core-component-c02)
for environment inputs, reload behavior, probe semantics and operator commissioning.

### One-command contract release

From the Core checkout, run:

```bash
node scripts/contracts-release.mjs @voicechat/make-contracts --version 1.6.0 --source /assigned/make --commit <full-sha> --consumers make=/assigned/make-consumer,core-ui=/assigned/core-ui
node scripts/contracts-release.mjs @voicechat/shared --version 0.1.27 --source /assigned/core-source --commit <full-sha>
```

The source must be clean, including untracked files. Owner contract versions must
already match the committed workspace manifest. The command clones the source
locally into a disposable detached checkout, installs locked owner build tools
with scripts disabled when a lockfile exists, and runs `npm pack -w <package>`.
Shared uses the selected commit's `build:core-contracts` script, which derives
its peer baseline from that commit's lockfile. No source checkout is switched or
version-bumped. The packed name and version are verified before Core is changed.

Since 0.1.38 the Core-side peers of the packed Shared (Identity, SDK, Voice, agent,
browser, image-studio and make contracts) are published as optional `"*"` ranges
(`peerDependenciesMeta.optional`): services own other versions of these private
packages and must never fetch them from the public registry. The exact Core
versions stay in the archive's `release-source.json` (`corePeers`). Consumers that
also depend on packages with exact Shared or component-runtime peers (chat-ui,
Identity) add root overrides `"$<name>"` for `@voicechat/shared`,
`@sislexa/component-runtime` and `@sislexa/agent-contracts`.

Archives use a SHA-256 prefix of 12 characters in the asset name. Every tracked
source `package.json` reference is updated to the relative vendor archive;
existing peer references become exact version pins. The npm lockfile and both
`dependency-snapshots.json` and `vendor/owner-artifacts.json` record the release,
including SHA-256, SHA-512 integrity, full source commit and provenance.

Consumers are explicit checkout paths, optionally `name=path`; bare names such
as `make` resolve relative to Core's working directory. There is no sibling
workspace discovery. Each consumer receives the same archive and pins, followed
by lockfile resolution and a clean `npm ci --ignore-scripts --strict-peer-deps`.
This replaces that consumer's `node_modules`. JSON result lines identify each
consumer's pass/fail and retain npm's conflicting peer chain. Failure does not
prevent checking subsequent consumers; the overall exit status is nonzero.
See [deployment](deploy.md#contract-pin-release) for review and retry semantics.

### Operation and consumption ownership

Operation, usage and billing contracts have moved to `@sislexa/sdk`.
The historical `platformOperation.ts`, `platformUsage.ts` and `billing.ts`
implementations described below are no longer Core Shared source files.
Use explicit owner exports instead of adding local copies or runtime barrel
re-exports. Identity owns stable account subjects; Core owns admission and
transport integration with those public contracts.

### Historical sislexa operation and consumption contracts

`platformOperation.ts` defines version 1 accounting context with immutable user ID,
identity issuer, calling client, payer, environment, initiating module, project,
and operation ancestry. `parsePlatformOperationContext` validates structure and
returns a frozen copy; it is not token verification or authorization.
`createChildPlatformOperationContext` retains the original user, payer, project,
environment, and module while changing the actor and child operation ID.

`platformUsage.ts` summarizes trusted finalized leaf events by the initiating
module. Input, output, cache-read, and cache-write counters must be disjoint;
provider adapters own normalization. Reports filter by user/issuer/environment,
half-open time range, and optional project/payer. Identical event IDs are deduplicated;
conflicting payloads and unsafe numeric counters are rejected. Zero total usage
has a null percentage. The pure reducer is not a durable ledger or a spending
authorization mechanism. Both contracts are exported by `index.ts`; production
routes, account migration, and activity collection are not integrated yet.
The implementation sequence is tracked in the
[sislexa platform plan](../plans/sislexa-modular-platform.md).

`billing.ts` adds bounded integer micro-USD limits, explicit unlimited (`null`)
versus zero policy values, reservation lifecycle types and strict principal/policy
shape validators. These definitions do not authenticate callers or reserve funds.
`AccountAccess.userId` and `AuthenticatedAccount.userId` are additive optional
stable-subject fields for rolling upgrades; billing consumers must reject older
providers that omit them rather than substitute a login name. Shared 0.1.3 is the
contract foundation for the independent SDK and Billing repositories.

### Managed environment contracts

`environment.ts` defines the managed stand lifecycle, Core release selection,
operation kinds/stages, readiness thresholds, and the user/reserved settings
catalogs. Environments-v3 adds optional per-module machine placement, durable
environment-link views and their reserved port range, plus empty versus production
snapshot provisioning data. `parseModulePlacement` keeps external environments and
embedded Core modules on the primary machine and rejects machines outside the
environment. Settings patches reject unknown and reserved keys, duplicates, unsafe
dotenv characters, and short administrator passwords. Secret encryption and
provisioning belong to consumers, not Shared.

`projects.ts` owns the Delivery Control external-task upsert/reference contracts and
the exhaustive external-state to board-column mapping. `integrationTokens.ts`
contains the project integration-token view and the `tasks:external` scope; token
secrets are deliberately absent because consumers return them only at creation.

`managedStandPaths` builds the project-local `environments/stands/<id>` layout,
including `temporary/repository`, `config/stand.env`, and `config/overrides`;
Windows and the production identity are rejected. Compose project identities use
pure FNV-1a over UTF-8 project-id bytes, and data volumes derive from that identity.
`manifests.ts` requires `environmentId` for `stand`, forbids it for other kinds,
and forbids `taskId` on stands. Parser and POSIX/macOS layout coverage lives in
`environmentV2.test.ts`.

Environments-v4 adds `ModuleSelection.machineIds` with 1..10 unique non-empty
machine IDs. `machineId` remains accepted with single-replica semantics and its
legacy output shape; supplying both fields is rejected. Placement checks every
replica against the environment machines and retains the external/embedded rules.
Project membership is established by consumers when assigning environment machines.
`EnvironmentLink.transport` is `vpn` or `tunnel`; `address` is the client-facing
service address. Definitions include required `publicHost` and `lanAccess` fields.
`parseEnvironmentPublicHost` accepts null or a lower-case DNS name (up to 253
characters, labels up to 63), rejecting URLs, IPs, ports, paths, wildcards and
whitespace with explicit errors. `parseEnvironmentLanAccess` accepts booleans
only. Consumers supply null/false defaults for pre-v4 records. Operations add
`migrate`/`cutover`, and stages add `files`/`freeze`. Validation coverage lives in
`environmentV4.test.ts`; runtime provisioning and operator commissioning belong
to downstream tasks.

Distribution requires a committed source: run `npm run build:core-contracts --
--version 0.1.17 --commit <contracts-commit-sha>`, then vendor and pin the archive
with its provenance in a follow-up commit, following the 0.1.16 snapshot. A dirty
working tree cannot serve as the release commit.

0.1.18 (`voicechat-shared-0.1.18-182c0773a2ae.tgz`, contracts commit `7aaea110`) adds chat
service data: the conversation setting `loadServiceData` (default false), `TurnMeta.serviceData`
size summary, the pure `stripServiceData(meta)` helper (drops `meta.activity`, reduces
`meta.request` to model, permission mode, prompt size and KB context) and
`REST.messageServiceData(conversationId, messageId)` with `MessageServiceData`
(make-chat-service-data-v1 B01).

0.1.19 (`voicechat-shared-0.1.19-6eb18257f30f.tgz`, contracts commit `e28cfec6`) adds
`DevelopmentReadiness.knowledgeBase: 'connected' | 'absent'` (missing = connected): an absent
knowledge base does not require a knowledge source, repository `docs/**` and README count as
knowledge, and the `knowledge_sources` gate result records it (reliability-v2 B03).

0.1.20 (`voicechat-shared-0.1.20-1654ee1de8f9.tgz`, contracts commit `e26ed457`) adds paged
conversation history: `REST.conversation(id, { limit, before })`, `ConversationHistoryQuery`,
`ConversationWithMessages.history` (`hasMore`, `oldestId`, `total`) and
`INVALID_HISTORY_CURSOR` (reliability-v2 B01).

0.1.21 (`voicechat-shared-0.1.21-fcf5f27bcc29.tgz`, contracts commit `7b3cc1d3`) adds optional `limit` and `before` to the `conversations:get` IPC contract (paged history for the renderer).

0.1.22 (`voicechat-shared-0.1.22-2374d42bebbf.tgz`, contracts commit `22eb01a9`) adds knowledge base modules: `KbModule`, `REST.kbModules`, the `module` filter and `<module>:<path>` file topic ids, and the typed knowledge service RPC registry (kb-service-v1 B01).

0.1.23 (`voicechat-shared-0.1.23-d6509beb7835.tgz`, contracts commit `765b3a23`) drops an unused `KbScope` import from `ipc.ts` so consumers compiling with `noUnusedLocals` accept the knowledge base module contracts.

0.1.24 (`voicechat-shared-0.1.24-d1f695c1a28a.tgz`, contracts commit `6cb5a147`) adds dev stand contracts: `DEV_COMPONENT_REGISTRY`, `DevStandManifest`, dev build ids `<version>-dev.<sha12>` with `isDevBuildVersion`, dev stand REST and the agent `devProcess.*` RPC (dev-lane-v1 B01).

0.1.25 (`voicechat-shared-0.1.25-b9fb6f8fdc76.tgz`, contracts commit `3444a1ba`) moves the agent contracts peer to 1.3.0 (agent 0.23.0 with the devProcess RPC, dev-lane-v1 C01).

0.1.26 (`voicechat-shared-0.1.26-7117c54e28b6.tgz`, contracts commit `1cc31438`) moves the make-contracts peer to 1.4.0 (Make project mode port, make-project-mode-v1); Make cannot install make-contracts 1.4.0 next to Shared 0.1.25 and older.

0.1.27 (`voicechat-shared-0.1.27-39a478888a3a.tgz`, contracts commit `6d302b4f`) adds subproject contracts (`parentProjectId`, `subprojectCount`, `REST.subprojects`, board `projects` filter, `displayColumnId`, `subprojectColumnFor`; board-subproject-view-v1 B01), multi-project integration tokens (`projectIds`; board-subprojects-v1 B01) and the `releases:automate` token scope, so the Kanban shared copy no longer diverges.

0.1.28 (`voicechat-shared-0.1.28-28e9e61f4571.tgz`, contracts commit `f29f68ef`) makes the 0.1.27 additions optional (`parentProjectId`, `subprojectCount`, `Board.projects`, `IntegrationTokenView.projectIds`): consumers that compile shipped sources of older packages keep building.

0.1.29 (`voicechat-shared-0.1.29-7d71eb7c0230.tgz`, contracts commit `3eb9ed21`) adds the conversation summary contract (`Conversation.summary`, `REST.conversationSummary`/`conversationSummaryRefresh`, chat-history-v1 B02), the bounded cold start helper (B01) and the `mcp-history` context toggle (B04).

0.1.38 (`voicechat-shared-0.1.38-ca752c856bd8.tgz`, contracts commit `0a851f7b`) publishes the Core-side peers as optional `"*"` ranges (exact Core versions in `release-source.json` `corePeers`); no contract changes.

0.1.39 (`voicechat-shared-0.1.39-7179e01e06f2.tgz`, contracts commit `de3dd79e`) adds the Core-issued ticket delegation to `EnterTicketRedeemResponse` (`delegation: { token, expiresAt }`, `isTicketDelegationToken`, `isEnterTicketRedeemResponse`; deployment-profiles-v1 B02). The matching `@sislexa/component-runtime` 1.2.0 (`sislexa-component-runtime-1.2.0-8639602851f7.tgz`, same commit, packed with the workspace version raised only in the archive) validates it in `redeem()` and makes `CoreDelegationClient` use it by default.

0.1.40 (`voicechat-shared-0.1.40-ea2ec84dac0d.tgz`, contracts commit `5a097e76`) adds the shared-service RPC authority table and MCP token contract (`SHARED_SERVICE_RPC_ROUTES`, `authorizeSharedServiceRpc`, `APPLICATION_ASSISTANT_KIND`, `CORE_ID_HEADER`, `CoreMcpTokenClaims`, `TrustedCoreEntry.serviceCredentialRef`/`mcpSecretRef`; deployment-profiles-v2 B17). The matching `@sislexa/component-runtime` 1.3.0 (`sislexa-component-runtime-1.3.0-af19f57927ad.tgz`, same commit, version raised only in the archive) adds `signCoreMcpToken`, `verifyCoreMcpToken` and `authenticateCoreRequest`.

0.1.41 (`voicechat-shared-0.1.41-f6fc0d800c71.tgz`, contracts commit `ce8eaefd`) lets a shared service act for the user of the turn it serves with the core MCP token (`MCP_TOKEN_HEADER_NAME` = `x-sislexa-mcp-token`), adds the `{ userArg, field }` authority, route `readMethods` and `SharedServiceCaller.readOnly`, the Web Reader methods `context`/`logBrowserEvidence`/`projectResource` and `/internal/playwright-reader/service`, and the read-only task `scope` claim (`CoreMcpTaskScope`, `isCoreMcpTaskScope`; deployment-profiles B21). The matching `@sislexa/component-runtime` 1.4.0 (`sislexa-component-runtime-1.4.0-906e79891542.tgz`, same commit, version raised only in the archive) signs and verifies the `scope` claim and adds `verifyCoreMcpTokenWithSecret`.
The current component-runtime workspace is version 1.4.0, matching the published
1.4.0 implementation: all eight source files are byte-identical to that archive.
Earlier packaging raised the version only inside the archive and left the
workspace at 1.0.1. That stale workspace label caused peer resolution failures
when installing newer owners into Core. Historical published 1.0.1 lacks the
shared-service and Core MCP token APIs; do not lower a consumer's minimum to
1.0.1 merely because a newer Core checkout once retained that label. Validate
both the published implementation and the normal consumer `npm ci` resolution.

0.1.35 (`voicechat-shared-0.1.35-edd37b360ff4.tgz`, contracts commit `c0d0b635`) adds `OperatorAssistantModel` (run or custom model, `mcp_only` / `unrestricted` execution) with `normalizeOperatorAssistantModel`.
0.1.34 (`voicechat-shared-0.1.34-c3ff9d49a8d4.tgz`, contracts commit `a8d66771`) adds the operator assistant contract: `OperatorAssistantMode`, `OperatorActionKind`, `OPERATOR_ACTIONS_BY_MODE`, `OperatorAssistantLimits` with defaults, ranges and `normalizeOperatorAssistantLimits`.
0.1.33 (`voicechat-shared-0.1.33-eb9abc5a5763.tgz`, contracts commit `b33170a6`) widens the Identity peer range to `>=1.4.2 <1.6.0` for Identity 1.5.0 (API tokens); no contract changes.
0.1.32 (`voicechat-shared-0.1.32-7a8e1732ddcf.tgz`, contracts commit `8cb7aaa1`) adds `qaStages`/`normalizeQaStages` (enabled QA stages of a project, default none), `executionEngine` (`board` | `worker`) on projects and tasks, and `integrations.ts` with the board cards snapshot and card actions contracts (`tasks:read`, `tasks:control`).
0.1.31 (`voicechat-shared-0.1.31-cf6eccb367da.tgz`, contracts commit `bc0fafa2`) changes `MergeRun.targetBranch` from the literal `main` to `string`: merge runs store the project base branch (`ciBaseBranch`) as their target (SISL-736).
0.1.30 (`voicechat-shared-0.1.30-2615fa58a0fc.tgz`, contracts commit `b0fb4b2f`) adds `ConversationContextUsage` (`Conversation.contextUsage`, thread fill of the latest turn with the model window table) and `REST.conversationThreadReset(id)` → `POST /api/conversations/:id/thread/reset` (chat-history-v2 B01).

### Existing modules

| Модуль | Ответственность |
|---|---|
| `types.ts` | Разговоры, сообщения, настройки, пользователь, провайдеры и модели, метаданные/usage хода, статусы разговора. |
| `imageStudioInternal.ts` | Внутренние пути и лимиты отдельной студии картинок, тело запроса генерации с исходником/референсами и его валидатор. |
| `applicationFrontend.ts` | Frontend artifact manifests and the host API version. API 1.1.0 adds localized labels/language for shared dialogs and notifications; Make UI requires at least 1.1.0. Older panels remain compatible. |
| `protocol.ts` | Имена REST-путей, JSON-сообщения `/ws`, бинарные кадры, активные ходы и ответы API. |
| `webRecorder.ts`, `webRecorderScenario.ts` | Контракт host/Recorder, шаги сценария и чистая нормализация/лимиты/склейка записи. |
| `ipc.ts` | Полный набор мостов `window.*`; компоненты UI знают только эти формы. |
| `agentProtocol.ts` | Протокол `/agent`, политика выполнения, файловые операции, PTY, телеметрия и сведения о машине. |
| `projects.ts`, `kb.ts`, `admin.ts`, `auth.ts` | Контракты проектов/канбана, базы знаний, администрирования и входа. |
| `ci.ts`, `pricing.ts` | Контракты CI-раннера (команды, слоты, раны, шаги, отчёт по расходу) и прайс моделей с `estimateCostUsd`. |
| `cc.ts`, `codexSessions.ts`, `mcp.ts` | Контракты наблюдателей Claude Code/Codex и MCP. |
| `version.ts`, `agentInstall.ts` | Версия агента, минимальные версии инструментов, сравнение semver и команды установки. |
| `stateMachine.ts` | Детерминированный голосовой автомат и barge-in. |
| `streamJson.ts`, `codexStream.ts` | Преобразование CLI stream-json в текст, активность, usage и служебный лог. |
| `prompt.ts` | История, спикеры, вложения, режим разрешений, KB-контекст и подсказки служебных блоков. |
| `tools.ts`, `questions.ts`, `images.ts` | Разбор fenced-блоков `tool`, `questions`, `image` из ответа модели. |
| `sentences.ts`, `textPrep.ts` | Отделение произносимого текста от Markdown/служебных блоков и подготовка фраз для TTS. |
| `pcm.ts`, `format.ts`, `export.ts` | PCM/WAV-утилиты, форматирование и экспорт разговора. |

`projects.ts` owns the persisted `BoardView` contract and its defensive
`sanitizeBoardView` boundary. The `dueWindow` enum accepts `all`, `overdue`,
`today`, `week`, and `none`; `overdueOnly` remains as a compatibility field for
older clients and stored records. Quick completed slices remain explicit boolean
fields with false defaults. Unknown enum and non-boolean values are discarded at
the boundary.

`normalizeWebRecorderStep` отбрасывает повреждённые поля и принудительно стирает
текст sensitive-шага. `parseWebRecorderScenario` принимает до 1 МБ JSON и первые
200 элементов, пропуская невалидные; поля ограничены общими лимитами previewActions.
`appendWebRecorderStep` склеивает только соседние type одного поля до submit;
после click/submit граница сохраняется. Эти функции не зависят от DOM/Storage.
Запись v2 по полному URL, миграция legacy и интерфейс — в `apps/web-recorder`.

## Базовая модель данных

`previewActions.ts` описывает структурированные read/find/a11y-результаты Web Reader:
доступная подпись `label` у поля, необязательные disabled/readOnly/checked/expanded/
selected/required/invalid у описания элемента и узла a11y. `checked` допускает
`mixed`; остальные состояния логические. Ограничения чтения и алгоритм подписей
описаны в `server-internals.md` в разделе прокси веб-превью.

`Conversation` хранит серверные настройки конкретного чата: цель выполнения (`execTarget`), рабочий каталог, выбранные skills, LLM provider/model, permission mode, режим KB, проект и lifecycle-статус. Настройки чата намеренно отделены от глобального `Settings`: изменение одного разговора не меняет другие. Для Web Reader `previewEngine` выбирает proxy/chromium (старые разговоры — proxy); необязательный аргумент `conversations:setPreviewUrl` сохраняет выбор, а `isChromiumReaderConversation` определяет исполнителя модели. Команда BrowserCommand `status` читает метаданные без изменения lastActor; screenshot моста может вернуть page.url/title. Для веб-превью `previewUrl` — override разговора, а `projectPreviewUrl` — проектный fallback в том же снапшоте; override имеет приоритет. `ProjectSummary.previewUrl` хранит проектный адрес по умолчанию. Вид разговора типизирован: `assistantKind` — это `AssistantKind | null`, а не свободная строка. Рядом в `types.ts` лежат контракты браузерной сессии Playwright Reader (`Browser*`) и чистые функции для кадров и координат — они описаны в [features/playwright-reader.md](features/playwright-reader.md).

Каждый разговор обязательно несёт `ConversationScope`: `chat`, `kanban`, `make`, `console`, `playwright-reader` или `web-reader`. Это не декоративный тип, а часть контекста доступа: серверные список, поиск и получение истории сначала ограничиваются `userId` и точным `scope`, а для `kanban` требуют ещё совпадающий доступный `projectId`; без проекта kanban-запрос и создание отклоняются. Обычные вызовы без области совместимо означают `chat`, поэтому общий список больше не смешивает мастерские. Контракт аргументов находится в `packages/shared/src/ipc.ts`, серверная проверка — в `apps/server/src/routes/rest.ts` и `apps/server/src/db/database.ts`.

Клиент загружает индексы `chat`, Web Reader, Playwright Reader, Console и Make отдельными запросами и при открытии передаёт область известного разговора. Поэтому сохранённый URL после F5 восстанавливает разговор только в своей мастерской, а id из другого маршрута сервер возвращает как отсутствующий; Kanban использует отдельный проектный запрос. Реализация выбора и раздельных коллекций принадлежит опубликованному `@voicechat/chat-app`; в текущем Core checkout проверяется его точный tarball-артефакт, локального `packages/chat-app/src/store/chatStore.ts` здесь нет.

`Message` содержит текст, роль, время, движок, метаданные хода и фактическую цель выполнения реплики. Последнее важно для истории: будущая смена машины разговора не переписывает сведения о том, где исполнялась старая команда.

`Settings` описывает пользовательские настройки голоса, микрофона, Whisper, TTS, hands-free/VAD, поведения интерфейса и TTL временных managed-генераций. `generatedFilesTtlDays` задаётся целым числом 1–3650, а `DEFAULT_SETTINGS` устанавливает 30 дней; сервер валидирует и сохраняет значение на пользователя, UI использует тот же общий контракт.

Model access uses the personal deny-list in `llmAccess.ts`, not the user's role.
`allowedModels` filters the shared catalog; `clampModel` accepts only an allowed
catalog entry and replaces a stale saved selection with the first allowed model,
or returns null when none remain. `CODEX_MODELS` starts with `gpt-6.2-sol` and
excludes `gpt-5.5`; `gpt-6.3-astra` is second. See [the catalog and fallback rules](llm.md#модель-вызывается-как-cli-а-не-по-api).
`contextUsage.ts` assigns 500,000 tokens to GPT-6.2 Sol, GPT-6.1 Terra and
GPT-6.1 Sol, and 272,000 to the other GPT-6/GPT-5.6 models.

## Studio item contracts

The Shared barrel exports `studioItemCard.ts` for composition, revisions,
drafts and diffs, and `studioTrust.ts` for the trust query, consent and
response. `StudioItemTrust.accessScope` describes catalog visibility.
Each `StudioConfirmations.level` describes evidence quality independently.
The optional filters in `StudioTrustQuery` match the fields of
`StudioTrustContext` (task, provider, model and Core version).
`StudioItemTrust.reports` contains separate `StudioTrustReport` entries.
Each `StudioTrustAssessment` adds `recommended`, `reasons` and `nextAction`.
Optional `excluded` counters expose only totals for `repeats`, `related` and
`synthetic`. The same module exports `StudioSafetyAction`, `StudioSafetyReport`,
`StudioSafetyVersion` and `StudioSafetyIncident`. Verification references a
`StudioAttempt`. The moderator protocol records the actor, version, time and
both verification outcomes.
A null `community` covers both missing and suppressed groups. A null
`tokensSaved` means no publishable measurement. See the
[REST contract](protocol.md#studio-item-trust).

## REST и WebSocket

Все пути берутся из объекта `REST`, строки вручную не дублируются. Динамические функции пути применяют `encodeURIComponent` там, где идентификатор может содержать пользовательский ввод. Типы request/response лежат рядом с доменом, а не в реализации fetch.

`ClientMessage` и `ServerMessage` — discriminated unions с полем `t`. `CLIENT_MESSAGE_TYPES` и `SERVER_MESSAGE_TYPES` являются runtime-перечнями и проверяются contract-тестами: новый вариант union обязан попасть и в соответствующий список. `preparation.run.updated` — лёгкая адресная инвалидация REST-истории подготовки с обязательными `projectId`, `taskId` и `runId`; полную запись рана WS не дублирует.

Аудио микрофона передаётся бинарными PCM16-кадрами; управляющие события — JSON. TTS может использовать бинарный кадр с заголовком. Кодирование/декодирование должно оставаться симметричным между `protocol.ts`, серверным `ws.ts` и `packages/ui/src/remote/decode.ts`.

Ходы LLM адресованы `conversationId`. `ActiveTurn` переносит partial text, activity и usage при reconnect, поэтому клиент не должен считать WebSocket владельцем генерации. Сохранённые пользовательские реплики и обновления сообщения передаются существующим `chat.message` с полным `Message`; стабильный `Message.id` является ключом слияния optimistic, HTTP и повторных realtime-подтверждений. `claude.start/token/log/usage/done/error/active/queue` сохраняют обязательную адресацию разговора, а пользовательская отмена с partial завершается `claude.done` с сохранённым сообщением и `meta.interrupted=true`. Reconnect складывается из трёх авторитетных источников: REST-истории разговора, `claude.queue` из сохранённой SQLite-очереди и `claude.active` из процесс-глобального реестра текущих ходов; клиент объединяет их с локальным кэшем по `conversationId` и стабильным идентификаторам.

## Мосты UI

`ipc.ts` определяет фасады `RendererApi`, `RendererAudioBridge`, `RendererSttBridge`, `RendererClaudeBridge`, `RendererTtsBridge`, `RendererCcBridge`, `RendererCodexBridge`, `RendererAgentsBridge`, `RendererBoardBridge`, `RendererSessionBridge`, `RendererFsBridge` и `RendererPtyBridge`. Они публикуются в глобальном `Window` через `packages/ui/src/global.d.ts`. Web-реализация `RendererBoardBridge` также даёт `onPreparationRunUpdated` и `onReconnect`; последний не срабатывает на первом успешном соединении.

Имена методов исторически похожи на Electron IPC (`conversation:list`, `claude:send`), но это логические команды, не обязательный транспорт. Web реализует их через HTTP/WS, desktop устанавливает те же remote-мосты в renderer. Компонент не должен вызывать `fetch`, `WebSocket` или `ipcRenderer` напрямую.

The `releases:browserUiOverview` and `releases:browserUiAction` methods are
optional on `RendererApi`: they are browser-only controls introduced after the
shared Desktop host contract. A newer renderer must show an unavailable state
when an older Desktop host does not expose them, while the web HTTP bridge always
provides both methods.

## Протокол компаньон-агента

Core extends the pinned Agent contracts in `agentProtocol.ts`.
`AgentRegister` accepts partial `AgentInstance` metadata and `ServerToAgent`
includes `AgentDuplicate`.
`AgentWithUpdate.health` is optional and carries `reconnects10m`,
`duplicate` and an optional `warning` in REST and WebSocket lists.

`agentProtocol.ts` re-exports `remoteMedia.ts`. Its `RemoteMediaRpc` map pairs
each method with its input and result. The shared policy defaults to
`MEDIA_OFF`. The `REST.agentMediaDevices` and `REST.agentMedia` helpers build
the discovery and action URLs. Failed RemoteMediaResponse frames accept optional
code for older-agent compatibility. MEDIA_ERROR_CODES and isMediaErrorCode define
the allowlist: permission_pending, permission_denied, device_missing,
browser_missing and media_failed. Device hints also accept an optional code.
Core preserves these codes through the registry, executeMedia and REST while
masking arbitrary agent exception text; see [machine access](machines.md#remote-screen-and-browser).

`agentProtocol.ts` re-exports `remoteScreen.ts`. The `RemoteScreenRpc` map
pairs each method's input and output types. `RemoteScreenRequest` adds the
request ID, and `RemoteScreenResponse` carries a result or error. The shared
agent policy defaults to `remoteScreen: 'off'`. See [machine access](machines.md#remote-screen-and-browser).

The `browser.axtree` result includes `nodes` and an optional `truncated` flag.
Each `ScreenAXNode` requires at least one of `nodeId` and `role`. This supports
Agent 0.31 trees with child IDs and older trees with roles and optional depth.
The public `Done` result shape remains `{ ok: true }`.

`agentProtocol.ts` defines `AgentUpdateProgress`, `AgentUpdateResponse` and
`AgentUpdateSnapshot`. Both IPC list consumers and the WebSocket `agents`
frame use `AgentWithUpdate`. Its optional `updateStatus` includes status,
message, receipt time in milliseconds and, when available, the target version
and distinct phases in receipt order.

Сервер отправляет агенту exec/fs/pty-команды с корреляционными идентификаторами. Агент отвечает чанками stdout/stderr, итогом, результатом файловой операции или PTY-событием. `AgentRegistry` сопоставляет ответы ожидающим Promise/слушателям.

`AgentPolicy` содержит режим и allow/deny-правила. `evaluateAgentCommand` — чистый общий policy gate для однострочного exec. Живой PTY считается отдельно доверенным интерактивным shell и не пропускает каждую строку через этот evaluator.

`AGENT_VERSION` — версия распространяемого bundle. `TOOL_MIN_VERSION` связывает возможность с минимальной версией агента. При добавлении capability меняются оба значения, иначе сервер может послать старому клиенту неизвестное сообщение.

## Чистые конвейеры

Для повтора этапа `lab/runner.ts` передаёт в `runLabChecks` признак повтора.
Проверка `claims` обязательна даже при пустом списке проверок. Допускаются
`none` и `confirmed`. Для `unconfirmed`, `failed` и отсутствующего вердикта
проверка возвращает причину. При сравнении старых прогонов `stageReplay.ts`
согласует статус с результатом проверки.

В статистике Студии `turnsCostUsd` и `turnsEstimatedCostUsd` относятся ко всем
ходам с кубиком. Суммировать их по кубикам нельзя. `itemCostEstimateUsd`
распределяет оценку стоимости входа с учётом кэша пропорционально
`sentTokensEstimate` до суточной агрегации. Сортировка `cost` использует
эту долю. У общих итогов сохранены поля `costUsd` и `estimatedCostUsd`.

Голосовой автомат принимает событие и возвращает новое состояние/эффекты; он не запускает микрофон или плеер сам. Side effects исполняет UI-store. Это сохраняет тестируемость переходов `idle → listening → transcribing → thinking → speaking` и прерывания озвучки новой речью.

Числа отчётов считают чистые функции, а не SQL и не компонент: итоги расхода
CI-рана (`ciUsageTotals`, `sumCiUsageTotals`, `ciTaskTotals` в `ci.ts`) складывают
токены, запросы и время работы модели одинаково на сервере и в UI, а стоимость
берут от CLI либо оценивают по `pricing.ts` и помечают итог приблизительным.
Оценка живёт только в агрегаторе: в БД её не хранят, иначе смена цен переписала
бы историю задним числом. Тесты на такие функции идут на числах, без моков.

Прайс в `pricing.ts` — не «публичные ориентиры по памяти», а подгонка под факт. Он намеренно остаётся отдельным от SQLite `model_prices`: shared-пакет не имеет доступа к БД, и этой чистой таблицей по-прежнему считают CI-раны и импортированные CLI-сессии; админская правка влияет только на chat usageReport (`costFromPrices`).
Opus и fable сверены с `total_cost_usd`, который CLI назвал на реальных ходах
(строки `ci_run_usage` с непустой `cost_usd`): opus — 5/25/0.5/10, fable —
10/50/1/20 USD за 1M токенов вход/выход/чтение кэша/запись кэша. Запись кэша
взята по ЧАСОВОМУ TTL (2× вход): развести TTL по счётчикам нельзя, CLI отдаёт
один `cache_creation_input_tokens` без разбивки `ephemeral_5m`/`ephemeral_1h`, —
а пятиминутный тариф с фактом не сходится. Строки sonnet и haiku остаются непроверенными по фактической цене CLI. Для
OpenAI/Codex `pricing.ts` теперь содержит отдельные официальные записи по точному
modelId (including GPT-6.3 Astra, GPT-6.2 Astra/Sol, GPT-6.1 Terra and legacy IDs), а не семейный
regex: неизвестная или пустая модель остаётся unpriced. Без явных метаданных
выбирается Standard/short context; Standard/long применяется только при
`usage.contextTier = 'long'`, а неизвестный специальный режим не подменяется
базовым тарифом. Тест `pricing.test.ts` сверяет расчёт с
фактической ценой конкретных ходов, допуск 2% — сдвинется прайс, покраснеет он.
До 02.08.2026 таблица давала opus 15/75/1.5/18.75 и завышала его втрое; заметить
это было неоткуда, потому что у claude в отчёт идёт настоящая цена, а вся оценка
достаётся codex, — поэтому сверка теперь печатается в отчёте замера.

Там же сводятся семантики, которые у движков разные: `ciUsageInputTokens`
приводит вход строки к «без кэша» (исторические строки codex несут его вместе с
прочитанным кэшем), а `classifyCiToolCall` сводит имена инструментов
(`mcp__remote__read` у claude, `remote:read` у codex, `Read` у встроенного) к
одному виду — иначе разбивку вызовов по движкам нельзя сравнивать. Пометки итога
различают «оценка по прайсу» (`costEstimated`) и «прайса нет вовсе, сумма занижена»
(`costUnderstated`): второе — не то же самое, и молчаливого нуля быть не должно.

Stream-парсеры принимают строки событий CLI и нормализуют различия Claude/Codex. Необработанные события могут идти в диагностический лог, но пользовательский текст и usage должны извлекаться только распознанными ветками.

Промпт собирается централизованно. Здесь добавляются история, speaker labels, пути вложений, контекст проекта/KB и инструкции для `tool/questions/image/task-launch` — последние берутся из `chatInstructions.ts` по включённым пунктам `Settings.chatInstructions` (см. [llm.md](llm.md), «Договорённости в тексте ответа»). Служебные fenced-блоки затем вырезаются из произносимого текста, чтобы TTS не читал JSON.

### Запрос запуска разработки

Перед изменением проекта `CHANGE_AUTHORIZATION_HINT` в `prompt.ts` предписывает модели спросить разрешение через завершающий fenced-блок `task-launch`. Чистый `parseTaskLaunchRequest` принимает только валидный JSON с непустыми `title`, `description` и `acceptanceCriteria`, отделяет его от текста ответа и возвращает одиночный `TaskLaunchRequest` либо несколько `TaskLaunchProposal` со стабильными в пределах ответа идентификаторами. Обычные слова о задаче не являются сигналом. `task-launch` входит в `SERVICE_FENCES`, поэтому служебный JSON не озвучивается.

Непустота каждого текстового поля проверяется через `trim()`, но возвращаемое значение не обрезается. Поэтому `title`, `description` и `acceptanceCriteria` переходят из JSON дословно, включая крайние переводы строк, Markdown-отступы, списки, заголовки, кавычки и блоки кода; источник поведения и регрессия находятся в `packages/shared/src/prompt.ts` и `packages/shared/src/prompt.test.ts`.

Одиночный `TaskLaunchRequest` хранится в `TurnMeta.taskLaunch`, несколько предложений — в `TurnMeta.taskLaunches`: сервер добавляет их в merged meta до сохранения AI-сообщения. `claude.done` доставляет обычные `meta` и `message`, без отдельного поля предложения в `ServerMessage`, `IpcEventMap` или remote-мосте. Поэтому карточки восстанавливаются из истории вместе с сообщением, а UI связывает действие создания с конкретным предложением, а не с общим или последним состоянием сообщения.

## Правило изменения контракта

1. Добавить или изменить тип в тематическом shared-модуле.
2. Обновить runtime-список типов сообщений, если меняется WS.
3. Добавить unit/contract-тест без моков.
4. Реализовать серверную сторону и remote bridge.
5. Обновить fake API UI и поведенческий тест компонента/стора.
6. Для agent-протокола обновить версию и проверить старый агент.

Гейт: `npm run -w @voicechat/shared typecheck && npm run -w @voicechat/shared test`.

`RendererApi` remains a complete mapped contract: every current IPC channel is
required from the active host bridge. Independently versioned UI libraries keep
their generic test fake forward-compatible with later additive channels instead
of weakening the application contract. The Core UI release gate then verifies
that its concrete HTTP bridge implements the full pinned contract.

**Чистые модули Make и auth, добавленные roadmap-4 / auth-roadmap (2026-08-27).** Все без зависимостей, с тестами рядом: `lineDiff` (построчный LCS для подсветки правок), `makeSelection` (мультивыбор в дереве), `makeSearch` (regex/предпросмотр замены), `makeLint` (эвристики JSX/TS/CSS), `makeAutoImport` (импорт компонентов кита в точку входа), `makeTextEdit` и `makeReorder` (запись правок из превью в исходник по уникальным фрагментам), `makeStoriesGen` (CSF по пропсам), `wcagContrast`, `figmaTokens`, `darkTheme`, `mockTable`, `makeMockPrompt`, `jsonSchemaLite` (валидация моков), `makeDeploy` (конфиги Netlify/Vercel), `passwordPolicy` (общая политика пароля сервера и форм). Контракты: `MakeCheckIssue.severity/rule`, `MakePublication.allowComments`, `MakeComment.status/guestName`, `MakePublicComment`, `SessionInfo`, `LoginChallenge`, `SecurityEvent`, `InviteInfo`, `AdminDiskStats`; в `REST` — сессии (`sessionList/logoutAll/revoke/cookie/2fa*/reset/password/notices`), инвайты, `adminSecurity`, `adminSessions`; в IPC — `admin:userSessions/revokeSession/securityEvents/invites*/resetCode/setUserLlmLimit`. `RendererSessionBridge` получил опциональные `sessions/logoutAll/revokeSession/login2fa/twoFactor/inviteInfo/register/resetPassword/changePassword/securityNotices` — desktop-мост их не реализует.

## Один источник: выпуск 0.1.13 и копия в Kanban (2026-10-01)

Источник контракта — `packages/shared` Core. Потребители получают его архивом
`build:core-contracts -- --version <x.y.z> --commit <SHA>` (`release-source.json` с коммитом):
core-ui, Make, Web Reader, Playwright Reader. Тег GitHub для этого выпуска не создаётся: `v0.1.x`
в Core занят релизами самого Core.

0.1.13 добавляет состав релиза из выпусков приложений: `releaseComposition.ts` (манифест
`sislexa-release.json`, каталог выбора `ReleaseCompositionCatalog`, `ReleaseCompositionEntry`),
`ProjectRelease.composition`/`ProjectReleaseSummary.composition`, IPC-канал
`releases:composition` и `composition` в аргументе `releases:createBranch`. До этого core-ui
держал эти типы у себя, а Kanban — в своей копии.

`sislexa-kanban` пока держит свою копию `packages/shared`: её тесты и workspace-сборка завязаны
на исходники. Копия обязана совпадать с закреплённым архивом Core, кроме явного списка
исключений; это проверяет тест в Kanban. Правка контракта — сначала здесь, новый архив, затем
перенос в копию Kanban.

## Формат дат

`dateFormat.ts` — единый формат дат интерфейса (`ru-RU`): `formatDate`
(`29.08.2026`), `formatDateTime` (`29.08.2026, 01:38`), `isoDate` для атрибута
`dateTime` у `<time>`. Живёт в shared, а не в `@voicechat/ui`, потому что нужен
ещё и `@voicechat/admin-app`, которому импорт из `ui` недоступен (циклическая
зависимость). Без явной локали браузер отдаёт `8/28/2026`, где день и месяц не
различить — поэтому `toLocaleDateString()` без аргументов в интерфейсе не
используем.

### Текущее приложение в Reader

`previewProject.ts`: `READER_PROJECT_ORIGIN=https://app.internal`, типы
ReaderProjectRequest/Response и проверки адресов. readerProjectUrl переводит HTTP
алиас и точный origin текущего приложения в постоянный HTTPS origin, сохраняя
path/query/hash. isReaderProjectPath исключает служебные RPC/MCP и рекурсию preview.
Контракт ресурса содержит только method/path/headers/bodyBase64, адрес транспорта
ему не передаётся. Он одинаков для встроенного Reader и отдельного процесса.

## Workspace and published contract versions

Core owns the Shared sources in `packages/shared`. The public-chat composition
aligns the workspace manifest with published contract version 0.1.41; its release
commit `ce8eaefd` is already an ancestor of this source. Identity's actual
`>=0.1.38 <0.2.0` peer requirement is therefore satisfied without stale lock
metadata. The older Chat UI and Chat App archives still declare exact 0.1.10
peers; Core's root overrides select the current 0.1.41 workspace for these two
consumers. Their integration remains covered by the complete Core gate.

Owner archive pin replacement alone does not refresh dependencies or peers in
an existing lock entry. Regenerate that entry from the new archive and verify a
clean `npm ci` before accepting a composition. Never hide a peer mismatch with
`--legacy-peer-deps`; align the owner declaration or the selected contract.

## Codex command start telemetry

parseCodexActivity retains item.started for command_execution and mcp_tool_call.
The entry kind is other, with the original raw event, a readable command summary,
and toolUseId from item.id. Completion remains tool_use to preserve existing CI
call accounting. Consumers can pair the raw item lifecycle by ID and timestamp;
a completed-only legacy record does not establish a command duration. Agent
message starts remain ignored. No token allocation is inferred from cumulative
turn.completed usage. Consumers running pinned older Shared parsers need an
updated dependency before starts become available.

## Rendering mode capabilities

`capabilityInstructions` in `packages/shared/src/capabilities.ts` is pure; its fifth `shortCatalog` argument defaults to true. When a selection object exists, even if it selects no scenario or skill, selected entries are rendered in full and omitted from a compact remainder ordered as scenarios then skills. Each remaining row contains only its ID and newline-normalized title, preceded by one `capability_load` instruction. If nothing remains, no catalog entry is emitted.

With a null or missing selection, or with `shortCatalog` explicitly false, the function uses the original `capabilityCatalogText`: its introduction and each remaining item's `when` description are preserved. Shared does not read the environment; the server resolves the rollout flag and passes a boolean.
