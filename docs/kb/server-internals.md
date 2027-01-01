---
updated: 2026-12-25
checked: 401762880
areas:
  - apps/server/src
  - packages/knowledge/src
  - packages/shared/src/environment.ts
---

# Backend изнутри: сборка, маршруты, сессии и сервисы

## AI Studio scenarios

`GET /api/studio/items?type=scenario` includes shared-mode capabilities visible to
the viewer and two Studio-only templates (review and cart). Use
`scenarioView=favorites` or `scenarioView=mine` before pagination. Cards expose
configured models, unambiguous work usage over 30 days, a warning and the latest
check matching the effective content and version. The Studio templates are
outside the chat dispatcher.

`GET /api/studio/scenarios/<encoded item id>` returns examples, runs and the
cart plan where applicable. POST accepts the actions in `StudioScenarioAction`.
Access is resolved through the catalog first. A private app_config key scopes
favorites, examples and run snapshots by user, tenant and source identity.
Writes use compare-and-set. Draft preparation rejects nonempty text and never
writes to a chat. Saving from a run copies its example. Checks of recorded turns
require the owned temporary chat, marker, matching input and one answer.
Human-readable completion criteria alone cannot establish a passing check.

Both cart modes use `executeStudioCart` with a fresh session supplied by the
caller. Only presentation waits differ. Core compares every submitted state
against the versioned plan, including totals in cents and persistence after
reload. These are client observations, not authenticated browser telemetry.
No model call or background job is started by these routes.

## Studio stage graph model admission

`POST /api/studio/graphs/run` validates every model executor before scheduling any
branch. `routes/studioGraph.ts` resolves a provider-specific full catalog ID or a
unique alias through the Laboratory matcher `labModelMatches`, writes the canonical
ID back to the executor and dispatches only that ID. User denial entries and the
deployment chat-model allowlist are canonicalized through the same matcher before
comparison; a restricted model or text-only deployment returns 403
`model_unavailable`, with no fallback to another model. See the
[HTTP error contract](protocol.md#studio-stage-graph-model-validation).

## Built-in text runtime

`prompt/builtinRegistry.ts` and `builtinTools.ts` define source defaults,
protected entries, required markers and tool-description IDs.
`prompt/builtinItems.ts` loads validated latest overrides once for an attempt.
The context inspector uses the same text resolver as prompt assembly.
`pinBuiltinTools` adds an opaque builtinSet handle only to Core MCP URLs;
`bindBuiltinTools` and `descriptionFor` resolve that set for tool listings.
The handle grants no authority, is released with the turn and changes descriptions
without changing input schemas or handlers. Subsequent attempts load new revisions.

Applied entries are recorded as snapshot items with source builtin, exact text,
revision and hash. Tool catalog observation retains input/output schemas only
when the catalog is complete. Builtin usage rows distinguish instructions,
skills, scenarios and tools; their parent prompt blocks own sent bytes to avoid
counting the same bytes twice. Only attached builtin tool IDs receive invocation
counters.

Operator overrides modify the fallback capability set before stored entries
are merged; the stored system operator mode's capabilities and laboratory drafts
still take precedence. Shared mode editing remains separate from editing source
fallback text. Core safety prefixes and tool permissions remain code-owned.
See [API](protocol.md#studio-http-contracts), [storage](data-auth.md#studio-persistence)
and [existing built-in text details](llm.md).

## Attempt snapshots and usage lifecycle

`turnSnapshots.ts` packs item text and request pieces into hashed blobs.
The before snapshot records source revisions, settings, history digest, file
hashes, schemas and order. The after snapshot records the response, bounded
redacted tool-call excerpts, stage events, usage and workspace changes.
Workspace inventory compares size/mtime, not file contents; incomplete inventory
sets workspaceComplete false. Replay requires suitable retained request content,
and executes with tools disabled, no inherited session, files or working directory.

`server.ts` supplies an ownership-checked snapshot-file reader and prunes
expired snapshots at startup and hourly. `db/repos/chat.ts` checkpoints usage
per turn and rebuilds affected UTC day buckets, preserving coverage after
snapshot expiry. Backfill repairs missing checkpoints; non-UTC periods use turn
buckets. Laboratory cost estimates use up to 20 recent positive measured
passed/failed runs per provider/model/mode/shared-mode tuple; a missing paid
variant falls back to the conservative formula and labels the estimate formula.

## Codex catalog and startup compatibility

`chatModelPolicy.ts` skips unavailable model IDs in `VC_CHAT_MODELS` with a
warning, while malformed entries still fail startup. An explicitly empty result
stays closed. Before dispatch, `deploymentModel` / shared `clampModel` select an
allowed catalog model for stale account or conversation preferences. The default
is `gpt-6.2-sol`. Database startup seeds new prices on both SQL backends and
runs the guarded `codex_standard_prices_20261212` migration; see
[price persistence](data-auth.md) and [the model catalog](llm.md).

## HTTP-маршруты

`GET /api/conversations/:id/turns/:turnId/request-diff?attempt=N` compares the owner's
saved attempt with the current context preview. It shares ownership and positive
attempt validation with `/snapshot` and `/snapshot/diff`. Omit the attempt for the
latest one. A missing or expired snapshot returns 404 `snapshot_not_recorded`.
`requestDiff.ts` matches ordered source IDs and compares revision hashes and UTF-8
byte counts. Only source-bearing context blocks participate. Runtime message,
history and separator spans have no preview counterpart. The response includes
item revisions, order/model/schema change flags and gaps, without prompt text or
schema bodies. Missing historical data yields `not_recorded` and prevents
`identical`. Tool schemas come from live grants or the last observed complete
catalog of the latest attempt (`toolsBasis`). Unavailable comparisons are null.


Studio verification is registered in `routes/studioRuns.ts`. Clients discover version 1 via the X-Studio-Checks response header on system capabilities. POST /api/studio/execute accepts an owned temporary chat ID, its marker and up to twelve ordered checks. The route reads the single saved assistant turn from the database, rejects unrelated projects and checks tenant membership. The interpreter in studioChecks.ts compares normalized fragments, JSON field values, file bundle shape, required tool order and forbidden tool names. Missing activity cannot satisfy a tool check. This endpoint checks recorded evidence and does not run arbitrary code or start model turns. The separate history probe uses a temporary History MCP broker registration and removes it in finally. It requires a project-free conversation with exactly one owned marker message, checks that the advertised tools are exactly history_search and history_get, and passes the verified search hit ID to history_get. The denied-context check uses a fresh unregistered turn. Empty JSON expectations and empty check sequences cannot pass. These source-level changes require an updated Core process.


`buildServer` in `apps/server/src/server.ts` is the composition root for Core HTTP:
it installs request-wide infrastructure and the authentication guard before
registering domain routers. The bulk REST API is registered from
`routes/rest.ts`; narrower domains register their own routers or proxies from
`routes/`, GitHub, Storage, KB, Make, Reader and machine modules.
`index.ts` imports `buildServer`, loads configuration and starts Core without
checking or loading the Agent installers. Each public installer handler in
`routes/agents.ts` calls `checkAgentInstallation()` before dynamically importing
`@sislexa/agent/installers`. A missing `windowsInstall.ts` affects all five
downloads because the entry point re-exports the Windows module on every OS.
The process log records the route and error, including the resolved path and
quarantine advice for a missing file. The client receives a generic 503.
See [Agent artifact ownership](machines.md#agent-artifact-ownership).

For `/api/*` and `/ws`, the early request hook enforces the configured browser
Origin policy and answers allowed API preflights before authentication. The
Identity guard then resolves the effective user for protected routes; public
Identity/application endpoints and narrowly scoped service or delegation flows
are admitted by their dedicated adapters. Route-specific authorization remains
inside the owning router (for example admin pre-handlers, conversation ownership
or the additional Make Desktop `req.user` check). The public contract belongs in
[protocol.md](protocol.md); this topic records server composition and lifecycle.

## Application manifest releases

`registerDeploymentApplications` reads owner pins once at route registration
and serves an enriched copy at `GET /api/system/applications` with no-store.
Only nonempty version, commit and releasedAt strings are copied; missing or
malformed sources do not fail registration. The original manifest continues to
drive disabled-route checks and effective capabilities.

Storage is switched independently of Core pins, so with remote storage
(`fileStorage.mode=remote`) the route reads `{version, commit}` from the
service's `/healthz` (2 s timeout, cached 60 s) and reports that instead of a
pin. `applicationInstallations.ts` stores the last seen release of every
application in app config `application-installations-v1`: a changed release
gets `updatedAt` = now, a first observation stays undated (except Core, whose
process starts with each deployment). The route adds `updatedAt` per
application and Core health adds a top-level `updatedAt`; the versions dialog
shows them as «Обновлено». Store failures leave dates unknown.
See [source precedence and mappings](deploy.md#application-manifest-release-metadata).

## Conversation cost completeness

`Conversation.costUsd` must be interpreted together with `costStatus`. `known` is the complete sum of priced AI turns. `partial` is the subtotal of the turns whose provider, model and token metadata can be priced, so it is only a lower bound and may legitimately be zero. `unknown` always returns `null`. Cached legacy `partial` rows without a subtotal are recomputed once; message changes and model-price changes invalidate the cached aggregate. The implementation and compatibility path are in `apps/server/src/db/repos/chat.ts`.

## Queue controls and user-input gates

`session.ts` forwards `answerQuestionId` on direct sends. With no backlog, a saved reply to the current pending question can pass admission. The turn manager reserves the conversation and rechecks the question with `answerPendingUserInput` before starting the turn. The question ID alone cannot bypass an existing queue.

A manual `queueOnly` send requires a saved message ID. On an idle conversation the first queued message sets `waiting` without changing the auto-send preference. Sending it through the queue bypasses manual admission. Removing the last queued item clears `waiting`.

`session.ts` dispatches `claude.queue.control` to `TurnManager.queueControl`.
The account-access check applies the conversation's product capability to this
command. Queue preferences persist through `db.chat`; wait disables automatic
dispatch, auto updates that preference, and approve selects one exact item without
interrupting an active turn. Admission reserves the conversation across asynchronous
checks. A pending question pauses dispatch until an admitted answer resolves it;
a stale send-now ID does not unpause or reprioritize unrelated work.
See [queue persistence](data-auth.md#queue-control-persistence) and
[user-input handling](llm.md).

## Make Desktop release adapter

`buildServer` registers `routes/makeDesktop.ts` under the existing Core auth
guard. `BuildOptions.makeDesktop` injects fetch, token lookup and the clock for
tests. Each registration owns a release metadata cache (five minutes, at most
32 entries) and deduplicates in-flight release lookups. Files stream from GitHub
through Core; the server-only token is not forwarded to signed asset URLs.
The route preHandler additionally requires `req.user` and sets private/no-store.
Binary asset requests (including update feeds and signed redirects) use a
15-second response-header timeout per hop, cleared as soon as headers arrive.
Body reads have a 60-second idle timeout; downstream backpressure does not count
as upstream idle time. There is no total transfer deadline. Closing the client
response aborts the upstream fetch and cancels its body reader. Completion and
errors clear timers and remove the close listener. Range requests and upstream
206/content-range/content-length/accept-ranges pass through unchanged.
`MakeDesktopOptions.headerTimeoutMs` and `idleTimeoutMs` allow deterministic
stream-lifetime tests without waiting real minutes.
See [the API](protocol.md#make-desktop-distribution) and
[deployment access](deploy.md#make-desktop-releases).

## Make stand window wiring

`buildServer` supplies live status and stop callbacks to `LocalMakeCore`.
Status uses a read-only runner command with an empty incarnation and returns
`ready: false` on runner failure. Open binds the Reader only after start
returns `state: ready`. Close restores the previous binding before stopping the
window; stop failures are tolerated. Reader model targets recover the saved
window URL through the matching Make conversation and its authenticated stands
route. See [the RPC contract](protocol.md#make-stand-window-rpc).

## Machine screen command dispatch

Media calls use a separate pending map. Both REST and MCP call
`executeMedia` in `agents/remoteMedia.ts` to check the stored grant, validate
the request and result, and log the action. Local and HTTP-backed machine
services support `remoteMedia`. The registry checks the online policy again
and rejects pending calls on revocation, disconnect or a 60-second timeout.
For failed media.result replies, the registry accepts only the shared media error
code allowlist and masks missing/unknown codes as media_failed. executeMedia
preserves those codes in its error and audit outcome. The REST media route returns
the safe value in both error and code (HTTP 502 for device failures); arbitrary
agent error text is not forwarded. Device hints retain optional code/settingsUrl.
For `media.play`, Core strips MIME parameters such as `codecs=opus`, trims
and lowercases the type, then validates the resulting audio type.
See [machine media access](machines.md#remote-screen-and-browser).

The output schemas in `agents/remoteScreen.ts` normalize Agent 0.31 results to
`{ ok: true }` for REST and MCP. Browser navigate, click, type, key and close
return an empty object, while screen input returns `{ done: true }`.
Browser AX trees preserve `truncated`, `nodeId` and `childIds`. Nodes with an ID
may omit `role`. Older nodes with a role and optional depth remain valid.

REST and remote MCP share validation and logging in `agents/remoteScreen.ts`.
`MachinesService.remoteScreen` supports local and HTTP-backed registries.
`AgentRegistry` checks the online policy and correlates by request ID and
machine ID. It also accepts Agent 0.31 replies (`browser.result`, `browser.error`
and `screen.result`). Only messages with an `execId` reach the pending exec lookup.
The registry rejects pending operations on disconnect, loss of permission
or a 60-second timeout. See [the screen contract](machines.md#remote-screen-and-browser).

## Headed browser window orchestration

`WindowPreparation` retains error status for 30 seconds from the failure. The next eligible window preparation request then sends `ensureBrowserWindow` again and publishes fresh preparing status; status reads alone do not retry. Concurrent requests share the active attempt. Completed results from an older attempt cannot overwrite its replacement.

`buildServer` creates `WindowPreparation` with owned-machine lookup, `defaultAgentId`, configured runner release and user-frame publishing. The REST intercept returns 202 and queues one opening per user/session; a newer start or DELETE cancels that pending opening. Ready rechecks ownership, capability and runner health before upstream start. The status route verifies machine ownership. Embedded Reader uses a preHandler and remote Reader uses the proxy intercept. The Make RPC uses the same preparation but awaits it before binding its Reader. See [Make browser](features/make-browser.md#headed-windows-on-the-users-machine).

`buildServer` passes `browserWindowRunnerVersion` to `MachineWindowRunners`.
Discovery rejects legacy/dev descriptors and mismatched versions or installation
markers before probing health. The matching path is derived from agent telemetry,
not accepted as an arbitrary announcement path. See
[descriptor ownership and rollout](architecture.md#user-machine-browser-windows).

## Consuming models from another Core

Text-only turn assembly keeps history in `prompt` and Core instructions in
`systemPrompt`; request diagnostics retain their combined text and character
count. Make file snapshots remain user data, while Core applies the text output
protocol through its own Make calls. See [transport](llm.md#text-only-claude-turns-never-resume)
and [Make text execution](features/make-browser.md#model-api-stand-restriction).

The optional `claude.send` flag `thin: true` survives every queue save,
restore and retry through `QueueTurnPayload`. Turn assembly in `turns.ts` requests
`systemPromptMode: "replace"` for Claude only when the final outbound request is
already `textOnly`, has nonblank instructions and has no web conversation. Thus
`thin` describes a text step; it neither makes an agentic turn text-only nor
changes tool permissions. Rolling summaries use the same transport directly:
summary instructions are the `systemPrompt`, while prior summary and new messages
remain in `prompt`.

The model-runner boundary is deliberately negotiated twice. The public
`POST /api/model-runner/v1/run` validator requires explicit `textOnly: true` and
a nonblank `systemPrompt` for `systemPromptMode: "replace"`; unknown modes and
combinations with tool transit or a web conversation return 400 before dispatch.
Its health response relays `capabilities.systemPromptReplace` only from the Claude
runner. Before any downstream dispatch, `RemoteLlmClient` checks that capability
at the destination health endpoint and sends replacement only for Claude. Codex
and older or unavailable-capability destinations receive no `systemPromptMode`
and continue through ordinary system-prompt negotiation without an error or retry.

Model API Stop clears the saved runner session so the next message can start with
rebuilt history while the upstream run finishes. It records `stopped` and
`costPending`, even before the first text delta. Empty stopped messages are
excluded by `historyText` and `coldStartPrompt` and do not trigger summarization.
This differs from the paid local Chat queue pause described below.

`loadConfig` reads `VC_CHAT_MODEL_API=true` into `chatModelApi`. `buildServer`
passes it to turn assembly and skips local ChatAccounting initialization when
it is enabled, even with a Billing transport. Turn assembly disables workspace
tools if tool transit is unavailable or `chatTextOnly` is enabled. Available transit
with text-only disabled retains the consumer's own workspace tools. The upstream
Core remains responsible for admission and settlement.
See [consumer configuration](llm.md#local-stand-consumer-mode).

For locally initialized ChatAccounting, `buildServer` supplies `logAdmissionFailure`,
which emits warning event `chat_accounting_admission_failed` with status and a safe
reason code. See [accounting diagnostics](data-auth.md#model-api-stand-billing);
this wiring does not alter admission, settlement or the model API bypass.

The consumer's `llm/toolTransitClient.ts` probes sockets every 20 seconds and
drops them after two silent periods; messages and pong replies refresh liveness.
A provider's pre-start 409 `tool_transit_unavailable` makes `RemoteLlmClient`
wait up to eight seconds for a fresh transit acknowledgement, redeclare tools
and retry once. Cancellation suppresses that retry; failure to redeclare reports
unavailability instead of sending a run without its tools.

## Speech API registration

`buildServer` registers `registerSpeechRunner` with the effective authenticator,
verified model token metadata and the configured STT/TTS runner pairs.
`VC_SPEECH_API_PROXY` defaults off. `speechProxyCapabilities` probes configured
runners; the model health callback filters the result by the caller's voice
capabilities. HTTP streaming and WebSocket relay are implemented separately
from model accounting. See [speech API](stt-tts.md#speech-api-proxy).

The route's `onRequest` hook checks the Voice-contract operation allowlist after
authentication, proxy enablement and tariff checks, before resolving the runner
URL, reserving connection slots or opening upstream HTTP/WebSocket connections.
It checks the raw path before URL normalization and rejects unsafe run IDs.
Forbidden operations return 403 `speech_proxy_forbidden`; the only permitted
WebSocket upgrade is STT transcription. `speechRunnerBase` accepts the operator's
configured HTTP or HTTPS endpoint, including private-network HTTP, while still
rejecting URL credentials, queries and fragments. The adjacent integration tests
verify rejected requests never reach the runner and consumer errors leave
permitted operations usable.

## Model API registration

The Model API uses the normalized Claude model for Web grants. Unknown
IDs fall back to `default`, which enables native search. Only `gemma-*`
grants expose a separate `web_search` through Haiku. The billing test in
`routes/modelRunner.test.ts` temporarily registers `gemma-4-31b-direct`
in `CLAUDE_MODELS` and removes it during cleanup. Its zero rate remains in
`packages/shared/src/pricing.ts` even though the shipped catalog omits it.

`buildServer` installs `modelTokenAuthority` before `registerAuthGuard` and
passes its verified token metadata to `registerModelRunner` after accounting
initialization. It also registers `registerModelProvider` with the same verified
metadata and Billing sessions. The opt-in `provider/anthropic/*` and
`provider/openai/*` routes stream raw HTTP through the service-token runner;
they have a separate concurrency allowance and settle observed usage without
CLI execution receipts. Registration passes the single `VC_LLM_RUNNER_URL` target
and runner service token from config; it does not reuse the per-engine run clients.
Other private runner operations remain unregistered.
The existing REST usage callback reads completed model-token settlements from
`AccountingStore`. Raw runner frame observation waits for the transport exit
before invoking terminal handlers; ordinary chat keeps its existing early
semantic-result behavior. See [model API](llm.md#api-моделей).

The adjacent chat changes publish projected `chat.history` after branch
edit/retry/select and strip service data from each message. Make's Core RPC
dispatcher validates `currentContext`, `projectUsage` and
`conversationAttachments` explicitly for compatibility with the pinned owner
contract. These are separate authenticated APIs, unavailable to models tokens.

## Operator handoff integration (SK-115)

`kanbanBridge/proxy.ts` includes `/api/kanban/handoff` in the existing proxy
prefixes. Export/import and continuation execute in Kanban. Core's
`routes/agents.ts` validates and authorizes the machine switch, then waits for
AgentRegistry's correlated result; see [protocol](protocol.md#operator-handoff).
This adds no Core deployment or database migration.

The same prefix list includes `/api/kanban/machines`, so Kanban's agent layout
migration (`/api/kanban/machines/:id/layout/migrate` and the bulk
`/api/kanban/machines/layout/migrate`, dry-run plan plus confirmation token)
reaches Kanban. `/api/agents/:id/storage/migrate` stays in Core: it moves only
the `ChatAI` storage root, has no dry-run and is not proxied.

Review since `7ad8ad53` also confirms `local-stand` in EnvironmentMode and
`readyStandEnvironment`: the base must be ready and its first machine must match.
The existing Make stand section below documents the live working-copy flow;
these changes do not alter KB host ports.

Module details: `voice:README.md`

Module details: `make:README.md`
Module details: `web-reader:README.md`

Backend — Fastify 5 на TypeScript ESM. Он не выпускает JS-артефакт: production и development запускают `tsx src/index.ts`, поэтому относительные импорты в исходниках имеют расширение `.js`, несмотря на физические `.ts`.

`httpDiagnostics.ts` assigns and returns a validated `x-request-id`, records
bounded counters by Fastify route template and emits structured slow/5xx events
with that correlation ID. Admin-only status and Prometheus routes are registered
after authentication in `server.ts`. Service proxies replace any raw forwarded
request ID with the validated Core value.

## Admin project quota

`PUT /api/admin/signup` accepts an integer `ownedProjectLimit` from 1 through 1000.
`routes/admin.ts` validates the limit before writing settings. The regression test
in `routes/rest.admin.test.ts` saves both boundaries and checks that after each
invalid replacement (0, 1.5 or 1001), GET still returns 1000.

## Admin storage integration

`buildServer` passes the storage service into `registerAdminRoutes`.
`buildAdminServer` creates its own storage runtime in embedded storage mode,
passes the service to the same routes and closes it on Fastify shutdown.
User responses call `usage(name)` when the service exists. Quota mutation is
an admin-only Identity operation, including null reset; missing FS-3 setters
return 503. Validation and authorization coverage lives in `rest.auth.test.ts`.
See [metadata and quotas](data-auth.md#file-storage-metadata-and-quotas).

## Core file storage

Machine storage is initialized by `machines/module.ts` on agent readiness.
It retries a pending move before default registration. The [machine storage
migration](machines.md#default-machine-storage-and-migration) runs through
the agent registry and the machines repository.

For SK-188, `routes/agents.ts` dispatches both
[storage POST routes](protocol.md#machine-storage-migration) to
`agents/storageMigration.ts`. The project route selects the machines to visit.
Each move applies to the whole machine, including its other projects.
A queued or executing merge on that machine returns `busy` before the move.
A merge awaiting a decision does not block it. See the
[active merge statuses](machines.md#default-machine-storage-and-migration).
`AgentRegistry.onAgentReady` resumes a queued move before
`agents/defaultStorage.ts` initializes storage. A returned status allows
initialization to continue. An exception skips initialization for that callback
and logs `Sislexa storage initialization failed`.

The remote adapter in `apps/server/src/fileStorage/remote.ts` requests `Accept-Encoding: identity` on full and ranged file downloads. Node fetch decompresses encoded bodies but retains the wire Content-Length. Forwarding that smaller length with the decoded stream breaks HTTP framing in the dev proxy. The Core route negotiates compression with the browser separately.

Chat/Required and text-only turns with Storage and tool transit expose
`chat_files_list`, `chat_files_read`, `chat_files_write` and `chat_image_generate`
through the existing history MCP transport slot. Both output tools recheck
ownership and use the conversation tenant. They share a 10-file, 20 MiB turn
budget in addition to Storage quota. ChatLayout sends attached/generated labels
to embedded Storage and via the remote PUT labels query parameter. `HistoryTurnEntry.filesOnly` replaces the history tool inventory,
so this exception to `VC_CHAT_TEXT_ONLY` does not grant history search, shell,
arbitrary filesystem writes, network or other workspace tools. The turn is sent as `toolOnly` with
execution disabled and a fresh conversation prompt; its grant is revoked on
completion. The prompt inventories the whole conversation's stored files, including
attachments from earlier messages, and tells the model to list/read them and to
open an image before describing it.

Every file call rechecks the conversation owner and Storage ACLs, and rejects other
spaces, conversations and noncanonical paths. `chat_files_read` does not trust or
reconstruct a path through `ChatLayout`: `fileStorage/chatRead.ts` parses the
`storage:<space>/<path>` reference, normalizes the relative path, then verifies that
the Storage space is owned by the caller, has kind `chat`, and refers to the current
conversation. Listing similarly walks only `ownedChatSpaces`; `ChatLayout` remains
the write-side folder allocator and filename reserver.
`fileStorage/chatRead.ts` bounds
text reads to 64 KiB, image sources to 32 MiB, outputs to 1 MiB per image, and each
turn to 20 reads / 8 MiB. Images are resized. PDF and office reads call the
`FileStorageService.readThumbnail` port, whose signature accepts a thumbnail size
but no document page or time selector; Core therefore returns only the available
single preview and explicitly labels non-image document previews as first-page
only. Unsupported previews and missing files remain different errors. Small text
uploads remain inline; other storage uploads are resolved as metadata when tools
are available rather than loaded into the executor request.

The model API transit uses this deployment's endpoint, never provider tools.
Without transit, image attachments are sent as bounded JPEG visual inputs only
when executor health explicitly announces `capabilities.inputImages` containing
the provider kind. Core forwards this capability and validates at most four
JPEG attachments on the model API route. Older executors keep the honest
unavailable-content prompt. The external runner must implement visual inputs in
text-only mode before advertising this capability; its code is not changed here.
Tool reads remain in the ordinary model run and its usage/accounting pipeline.

Core keeps per-tool Storage spaces as ACL boundaries. Inside each space,
`fileStorage/chatLayout.ts` uses the same relative paths as machine storage.
The journal reserves filenames, records aliases and resumes interrupted moves.
Conversation titles are display labels. Renames leave file addresses unchanged.

Migration runs one owner at a time, removes the legacy date component, reserves
collision suffixes, verifies a copied file before deleting its source, and resumes
from the persisted transfer journal after failure. `report` mode performs no
mutation. In remote OAuth mode, Storage token exchange needs the context of an
authenticated request by that owner, so Core queues the owner's migration on their
first such request after startup; other storage modes iterate users during startup.
Legacy conversation spaces with Storage shares cannot be represented as folder ACLs:
Core leaves those spaces intact, reports their share IDs with status
`shared-space-retained`, and the conversation panel exposes them separately through
`legacySpaces` under their original ACLs.

`authenticateRaw` admits Make owner MCP authority on `/api/storage/*` before
session authentication. It verifies the service credential, MCP signature,
expiry, application/Core ID, current conversation owner and account/tenant.
Mixed cookies or ticket delegation and scoped task-source tokens are rejected.
Missing account access, required password changes and tenant mismatches also
fail admission with `403 delegation_denied`; successful admission reconstructs
the current Identity account context. The legacy internal-token fallback is
available only without a component runtime; managed calls need `make.core`.
The file routes still enforce Storage ACLs. See [the authority contract](data-auth.md#shared-service-rpc-and-mcp-deployment-profiles-b17).

Core can use the standalone coordinator with `VC_FILE_STORAGE_MODE=remote`.
`fileStorage/remote.ts` implements the same `FileStorageService` port as the
embedded coordinator over `STORAGE_REST`, so chat attachments, `storage:` reads,
admin usage and the existing `/api/storage/*` surface share one integration.
In OAuth mode, Core sends the exchanged Storage bearer token without
`x-sislexa-user`. The Storage stub in `auth/oauth.integration.test.ts` returns
an empty file list before PUT and only lists the saved path when it matches
the requested prefix. Before reserving a new conversation folder,
`ChatLayout.ensure` lists that prefix and rejects an occupied folder with
`revision_conflict` (409).

Without a user token provider, Core uses the service credential loaded from
`VC_FILE_STORAGE_SERVICE_TOKEN_FILE` and asserts `x-sislexa-user`; authenticated
REST requests also forward the account tenant as `x-sislexa-tenant`. File PUT
and GET bodies use Node/Web streams and the process fetch pool, preserving
backpressure and connection reuse. Upstream contract errors retain their storage
code; transport failures become `storage_unavailable` (503). Direct node URLs
returned by Storage are passed through unchanged.

Remote `statFile` lists the parent directory and matches the exact entry path.
For root files such as `.stand.json`, it omits `prefix`; nested files use their
parent directory as the prefix. Storage's `normalizeStoragePrefix` appends `/`,
so passing the full file path would exclude the file itself. An absent exact
match still raises `not_found` (404). `fileStorage/remote.test.ts` uses the shared
prefix normalizer and covers stat/read of root and nested files, missing files,
and conditional GET without opening the upstream body.

Chat uploads register `uploadBody.ts` parsers in a Fastify scope used only by
`POST /api/uploads`. Raw/multipart bytes pass as an async iterable directly to
`writeFile`; Core does not assemble the whole file for the storage backend.
The coordinator uses the HTTP node client's optional `putStream` method, which
sends the iterable with fetch `duplex: 'half'`. Clients may alternatively accept streams through `put`; byte-array writes remain
compatible. The node writes blob PUT streams through an atomic temporary file. Machine storage and the Core-local fallback consume the bounded iterable into a
buffer; only the machine leg encodes it as base64 at `AgentRegistry.fsWrite`.
Legacy JSON parsing remains buffered. This route adds no environment variable or
schema migration and continues to use the configured storage node URL/token.
Multipart parsing must finish before metadata commits, so truncated or extra
parts cannot produce a successful file record. `fileStorage/chat.test.ts` covers
both backends, metadata, byte preservation, limits, authentication and CSRF.
See [request forms](protocol.md#core-file-storage-and-chat-settings).
Direct transfer uses `packages/file-storage/src/direct.ts` for HMAC-SHA256
capabilities and `/v1/direct/:blobId?sig=...` on the node. Core loads per-node
signing configuration at startup. A direct PUT writes one atomic staged part;
Core's authenticated file/commit assembles it on the node and publishes metadata.
The existing SQL and memory upload adapters persist the pending revision and
five-minute deadline without a schema change. Node manifests survive restart.
Completed/aborted sessions reject further signed PUTs, so URL replay cannot
alter published bytes. Direct writes share the multipart capacity reservation
of twice the declared size (staging plus assembly); quota reserves it once.
Core carries only metadata for these transfers. The node still buffers each direct PUT
up to 64 MiB and streams GET/Range from disk. Client switching is separate work.

Batch transport is implemented in `fileStorage/batch.ts`; the coordinator
provides quota preflight and copy. NDJSON input is bounded to 64 MiB and buffered;
multipart output executes and emits one operation at a time under backpressure.
Ordinary file downloads use a metadata-only authorization/stat lookup before
opening the node response stream. This lets Core answer cache validators without
node I/O and lets byte ranges stream node → Core → browser without buffering the
file. The node parses one RFC-style byte range and streams it with a bounded
filesystem read stream. Internal consumers and batch/small-content reads still
explicitly collect the streamed client body with `storageBytes`. Small-content
listing reads under the metadata transaction to keep content and revision paired.
Core streams eligible full downloads through Brotli/gzip above 1 KiB and
compresses eligible batch bodies before base64 or multipart emission. Range,
media and archive responses remain identity. Raw PUT parsers optionally stream
gzip/Brotli decompression. File PUTs enforce the configured file limit on decoded
bytes; parts and batch requests retain their 64 MiB bound.
Node POST `/v1/blobs/:blobId/copy` accepts `{targetId}`, uses the existing
bearer scope, validates both IDs, serializes capacity checks and copies through
a temporary file plus rename. No file bytes pass through Core for copy.
A missing node copy capability fails explicitly; there is no transfer fallback.
No new environment variables or schema migrations are required.

Core exposes resumable upload routes through the storage coordinator.
Part transfers release the metadata transaction after authorization, allowing
concurrent node writes. The node persists a private manifest and temporary parts,
atomically replaces individual parts, and assembles one part at a time into a
new blob before atomic rename. Core then commits the visible entry, preserving
the old file until commit. Completion retries after a metadata rollback reuse
the composed blob. Core and node run expiry sweeps at startup and every minute;
Core also cleans sessions whose space was deleted. Node expiry removes temporary
parts, retaining composed blobs because only Core knows whether they committed.
As with ordinary writes, a crash after metadata commit can leave an orphan blob
requiring host reconciliation. No fsync durability guarantee is introduced.


Legacy duplicate spaces remain visible, but metadata adapters list the registered
`storage_space_refs` canonical identity first for each owner/kind/ref. Without a
registered identity, the oldest creation time then space ID determines the
fallback, matching create-space adoption. The memory adapter retains identities
too, so later legacy inserts cannot change a registered choice.

`POST /api/storage/spaces/:id/merge-duplicates` previews with `{}` or
`{"dryRun":true}`; apply the returned snapshot with `{"previewToken":"…"}`.
Explicit `dryRun:true` always previews, and `dryRun:false` still requires the
matching token. Stale tokens fail atomically with 409. The survivor is chosen by
file count descending, creation time ascending, then ID. For each shared path,
newest `updatedAt` wins, then highest revision, then survivor preference and
space ID. Revisions are local to a space, so timestamps take precedence.
Older entries move to `.duplicates/<sourceSpaceId>/<path>`; occupied archive
paths receive a numeric directory below the source ID. Paths too long for the
archive prefix use a SHA-256 filename, retaining the original path in the preview.
Preview `moves` and
`conflicts` expose `toPath` for archives. Even equal-content entries are preserved.
Applying moves metadata and retains blob IDs, byte counts and entry revisions,
revokes deleted spaces' shares, and rebinds the canonical identity atomically.
Memory and SQL adapter contract tests cover conflicts and canonical ordering.

`apps/server/src/fileStorage/` embeds the FS-1 coordinator when
`VC_FILE_STORAGE_MODE=embedded`; the default is `off`.
`routes.ts` registers all `STORAGE_REST` operations after Core session auth,
rejects anonymous link access and restricts cluster information to admins.
The adjacent thumbnail route delegates ACL and revision lookup to the coordinator.
`thumbnail.ts` bounds concurrent Sharp jobs, applies EXIF rotation, uses the first
animated frame and emits WebP with JPEG fallback. Cached derived blobs live on
the source node and are probed before the source bytes are read.
PUT file bodies bypass all content parsers as raw streams; GET uses
`openFile` and Fastify `reply.send(stream)`. Both directions apply backpressure
through the HTTP node client. Revision and create-only preconditions remain
transactional. The configurable file limit defaults to 1 GiB. Legacy `readFile`
collects bytes only for existing chat consumers; chat JSON/base64 upload is unchanged. Errors use `STORAGE_ERROR_STATUS`.
`PATCH /api/storage/spaces/:id` accepts a nonempty `title` and returns the updated
space. The coordinator checks ownership inside the metadata transaction; write
collaborators cannot rename spaces. IDs, refs, files and shares are preserved.
This is the Core endpoint for Make project-title synchronization: send
`{ "title": "Project title" }` using the space owner's authenticated identity.
The route forwards only `title`; extra `ownerId`, `kind` or `ref` fields cannot
change space identity. Whitespace is trimmed and `updatedAt` advances. Blank or
non-string titles return 400 (`invalid_path`); a non-owner with a valid title
receives 403. The response is the updated `StorageSpace`, including access and
file usage. See `packages/shared/src/fileStorage.ts`,
`packages/file-storage/src/service.ts` and the rename regression in
`apps/server/src/fileStorage/routes.test.ts`.

Make owns obtaining the project title and deciding when to synchronize it; Core
does not resolve a Make conversation through its chat UI. Consumer title hooks
and local-project import belong to the Make owner (`make:README.md`), while
Core owns this authenticated space mutation. See the owner implementation for
import availability and synchronization triggers.

`runtime.ts` loads node tokens from configured files and polls health at startup
and every 15 seconds, without overlapping polls. Two consecutive failures mark a
node offline; a successful poll restores it. Shutdown clears and drains polling.
`BuildOptions.storageNodes` supplies fake clients for host integration tests.
Make consumers use these same authenticated REST paths with the user's context.

`server.ts` enables ticket delegation for enabled local Make when paired
application credentials are configured. `registerMakeProxy.prepareHeaders`
replaces browser credentials and identity headers after Core authentication,
sets the Core-to-Make bearer and Core ID, and issues a five-minute user grant.
`authenticateRaw` accepts Make ticket grants for storage and Make/preview paths;
`registerChatDelegation` admits storage only for Make ticket references. Storage
routes retain their per-user space ACLs. Shared `/internal/whoami` uses the outer
application delegation and rejects callers without a delegated user; forwarded
body headers cannot replace that identity. See
[Make authorization](data-auth.md#make-service-storage-authorization).

When the account setting `chatFilesBackend` is `storage` and the service is
enabled, uploads require a conversation owned by the caller. Core calls
`fileStorage.createSpace` for its owner's `chat` space with `ref=conversationId`,
then writes the file and returns `UploadInfo.storage`. Space creation is
idempotent across coordinators; the subsequent file write has its own metadata
transaction. Chat and Make project identities use the same uniquely indexed
SQL mapping, while legacy duplicate spaces remain listable. See
[idempotent spaces and cleanup](data-auth.md#idempotent-chat-and-make-spaces-sisl-808).
The default backend remains `machine`.

Conversation files use `fileStorage/chatLayout.ts`. Each owner has one `chat`
space per application, identified by `tool:<applicationId>`: `tool:chat` is
«Чаты», `tool:make` is «Make», and `console-reader` maps to `tool:console`
(«Консоль»). Other application IDs are adopted on first write. Storage's
idempotent create-space identity protects concurrent creation.

Core keeps folder mappings and aliases in `settings[storage-layout-v1:<userId>]`
using SQL compare-and-swap. Shared `recommendedChatStoragePath` returns
`chats/<conversationId>` or `projects/<projectId>/chats/<conversationId>`,
including task conversations. Attachments use `attachments/`, durable generated
outputs use `artifacts/` and temporary files use `.generated/`. Virtual
`conversation:<id>` paths start at the category. Filename reservations are
persisted before consuming streams. Duplicate names receive a numeric suffix.
Renaming only changes the display label.

Before saving a managed chat storage binding, `routes/agents.ts` retries
bootstrap up to six times when the first error line is `cleanup_or_consumer_busy`.
The delay increases by `VC_CHAT_STORAGE_BUSY_DELAY_MS` (default 250 ms) each time.

Migration first processes journaled folders in place, retaining space IDs,
shares, labels and ACLs. Journal state may point either to the former `chat-<id>`
prefix or to an older folder derived from the conversation title; both layouts
move to the immutable-ID root. The old prefix and filename mapping are saved
before moving entries. Existing category prefixes are preserved. Unlabeled legacy
files default to attachments. Old physical and virtual addresses remain aliases.
Deletion tombstones the mapping
and deletes only that folder (plus any retained legacy spaces of that conversation).
Storage still checks ACLs and quotas. Legacy orphan-space cleanup excludes
`tool:*` spaces; its admin endpoint and draft-upload cleanup remain unchanged.

Core runs migration at startup, one owner at a time. Remote Storage with OAuth
requires a request-scoped token exchange. In that mode Core queues each owner
on their first authenticated OAuth request after startup. Migration reports go
to stdout and failures to stderr (Fastify logging is disabled). Set
`VC_CHAT_STORAGE_MIGRATION=report` for a read-only report; the default `apply`
journals each destination before streaming a copy, verifies SHA-256, records the
old URL alias and deletes the source with its revision precondition. Only
top-level `YYYY-MM-DD/` prefixes are flattened; other nested paths are preserved.
Collisions use filename suffixes. Empty source spaces are deleted. A restart
resumes incomplete transfers without allocating duplicate destinations, including
a crash after copy or source deletion. Temporary copies count against Storage's
quota; insufficient space pauses migration safely and is logged for retry.
Storage currently cannot grant access to a folder: spaces with shares are retained
unchanged and reported with `shared-space-retained` and the share IDs, never
converted into tool-wide access. Owners whose migration fails are logged and
retried at the next startup. Historical file, stream and thumbnail reads use the
same Core alias resolver; message attachments need no JSON rewrite.

The space list never fails on the title sync: a storage answer that is not an array (or holds empty entries) is returned unchanged, and a failed conversation lookup or rename keeps the old title.

Remote adapter (`fileStorage/remote.ts`): the user's `admin` role travels as
`x-sislexa-role` (cluster and quota administration are authorized by the
service); a streamed upload dropped by the service is reported as 413
`quota_exceeded` with used/limit text when the sent bytes exceed the free quota,
and stays `storage_unavailable` otherwise; a failed preview falls back to the
original for PNG/JPEG/WebP/GIF up to 2 MB and answers 501
`preview_unavailable` for anything else.

A chat attachment is limited to `MAX_CHAT_UPLOAD_BYTES` (32 MB; the 64 MB body
limit of `POST /api/uploads` only covers base64 inflation). Every over-limit
path answers 413 `file_too_large` with `limitBytes` (`uploadTooLarge` in
`uploadBody.ts`). The limit is enforced inside the streamed body, so the remote
adapter rethrows a failure of the source instead of reporting a storage outage.

Chat, Required and model API turns can receive [Web tools](llm.md#web-tools-in-chat-turns)
without workspace access. Core registers `POST /mcp/web` when the service
is configured. A turn grant expires after an hour and cleanup revokes it
and cancels pending requests. Web-enabled prompts treat page content as
untrusted data and omit the no-tools hint.

Tool-free turns without a grant cannot
open attachment paths. `prompt/inlineAttachments.ts` puts UTF-8 text attachments
(64 KB each, 200 KB per turn) into the prompt, lists images, binary and larger
files with the reason they are unreadable, and the files are not sent to the
executor at all. Make conversations keep their own attachment labels.
The system part of such a turn starts with `TOOL_FREE_TURN_HINT` (`turns.ts`):
no tools, files or shell, answer with text only. Without it a model asked for
something only a tool could do printed made-up tool calls. Make turns are exempt.
Image uploads additionally expose `thumbnailAvailable`; consumers construct the
preview URL from the storage reference rather than routing preview bytes through
the transient upload map.
Upload resolution, retouch sources and attachment reads use coordinator access
checks. History JSON preserves `MessageAttachment.storage`; persistent reads
do not depend on the transient UploadStore map. Display paths use
`storage:<spaceId>/<path>`; file bytes remain on the configured nodes.

## Make file transport admission

Make turns use explicit conversation machine/workdir settings and scoped MCP
file access; `db/chat` no longer clears these fields on write or restart.
`mcp/makeFiles.ts` validates machine paths and 10 MiB transfers.
`server.ts` supplies transfers through authenticated owner `/api/make/:id/files/raw`
routes. Embedded availability requires both GET and PUT registrations; remote
availability probes an existing file through the authenticated Core proxy.
Older owner packages without these routes do not advertise transfers.

## Kanban access to machine files and uploads

`KanbanCore` gives the trusted Kanban service a narrow machine facade that
includes `fsRead`, `fsWrite`, `fsMkdir`, rename and delete operations
(`apps/server/src/kanban/core.ts`). The internal RPC dispatcher forwards those
calls to that facade, and the in-process adapter supplies the existing
`MachinesService` directly. These are transport primitives: Core does not use
them to select, sanitize, register or bind an operator-owned input bundle to a
task or run.

The upload port is similarly limited to metadata and bytes for an upload that
Core already knows. `kanbanBridge/localCore.ts` reads a local Core upload and
returns `null` when it is missing or stored on a user machine. It is not an
operator-state importer. Task preparation, orchestration and input
materialization belong to the external Kanban owner; the exclusion is enforced
by `apps/server/src/kanban/boundary.test.ts`, which asserts that preparation and
cluster implementations are absent from Core.

Android release endpoints are registered by the Machines module; the Machines
proxy allows only exact GET/HEAD public download paths before forwarded auth.
See [Android distribution](clients.md#android-apk-distribution).

## Application frontend registration

`buildServer` passes the complete `applicationFrontends` map and deployment to
`registerApplicationFrontends`. Registration rejects unknown frontend IDs before
filtering sources, then accepts an enabled local frontend ID or an enabled local
owner from its catalog runtime dependencies. The gateway still validates paths,
manifest IDs and source URLs, and uses the installed owner artifact when there
is no selected override. See [product panel artifacts](ui.md#независимые-артефакты-продуктовых-панелей).

## Standalone browser chat integration

The canonical integration note is `docs/browser-chat-integration.md`. Core
allows exact external origins through `VC_CORS_ORIGINS` and exchanges an
existing Identity authority at `POST /api/chat/session` for a short-lived,
in-memory browser-chat handle. The handle is restricted to chat REST/uploads
and the `/ws` session flow; Core rechecks the original authority and tenant or
delegated resource binding. Origin admission is not authorization, and the
text-only standalone socket does not expose the Sislexa shell or voice.

Delegated public clients additionally require
`VC_DELEGATED_CHAT_ENABLED=true` and managed Identity introspection. The flow
stays scoped to the selected conversation and paid text execution still
requires Billing admission. `scripts/external-chat-sample.mjs` is the pinned
external-host fixture; its browser and server tests verify integration code,
while deployed HTTPS/cookie behavior, Billing/runner execution and reconnect
after rollout remain operator acceptance rather than facts established by the
fixture.

## Запуск и dependency injection

### User memory

Core keeps explicit personalization in the owner's `app:<userId>` settings.
`answerPreferences` merges it with chat preferences for prompt assembly.
Project knowledge uses the Markdown index and scoped sources described below.
Neither stores versioned user facts. The public `userMemory` contract is in
`packages/shared/src/userMemory.ts`; `apps/server/src/routes/userMemory.ts`
registers the REST surface, `apps/server/src/db/repos/memory.ts` implements the
`db.memory` store, and `apps/server/src/userMemory.ts` connects selection and
background analysis to request assembly. Core owns `user_memory_facts` through
`db.memory` and excludes the table from environment snapshots.

`/api/memory/facts` supports owner-only GET (scope, category, q) and POST.
GET by ID includes revisions and per-revision last use. PUT checks
`expectedRevision` (409 on conflict), supersedes the old revision and
invalidates derived facts. POST links a derived fact via `derivedFromId`
within the same owner and scope bindings. DELETE clears text across all
revisions and descendants and returns affected IDs and revision numbers.
Indexes change in the same SQL transaction. No selection cache is used.

GET/PATCH `/api/memory/settings` controls `useMemory`, `recordMemory`,
`excludedCategories` and `categoryRetentionMs`. Omitted fields survive PATCH.
Both switches default to true. The feature flag is checked before settings.
Paused dispatch and background extraction check settings outside the fact
repository. `analyzeUserMemory` takes a category and an extraction callback,
then rechecks recording policy on insertion. Erasure remains available on pause.

GET/PUT `/api/admin/memory/retention` uses the Core admin guard. The nullable
`maxRetentionMs` caps retention for the installation. The earliest of the
record deadline, creation time plus category or admin duration, and parent
deadline becomes `expiresAt`. Tightening rules updates revisions and descendants
transactionally. Relaxation cannot extend an existing deadline. Search, detail
and turn selection exclude facts at equality with the injected clock.

POST `/api/memory/consents` queues one user fact revision for a recipient
project. Fields include text and optionally category (otherwise `shared`).
GET lists the owner's consents. POST `/:id/publish` under that path claims
the pending row and rechecks membership, source revision, policy and expiry
before inserting a project fact in the same transaction. DELETE `/:id`
cancels pending work or marks a publication `review_required`, withdrawing
the copy and descendants from selection. GET `/:id` returns the status.

`MemoryRepo.selectMemory` is the single turn-selection query. It checks the
caller's `useMemory` setting and excluded categories, then enforces current
project membership, conversation ownership and task bindings before returning
active facts whose `expiresAt` is strictly later than the injected clock. It
updates `lastUsedAt` transactionally only for rows that remain active. Only
project facts are shared with other members in the same project. Task facts
require a null `tasks.done_at`. Organization and method are reserved
owner-managed scopes without automatic selection.

Set `VC_USER_MEMORY=1` to let `withUserMemory` append the selected scope,
category and text to a copy of the outgoing prompt after snapshot recording.
With the flag off, ordinary request assembly is unchanged and does not read
memory settings or facts. Replay, delegation, isolated lab runs and turns with
personalization disabled do not receive the supplement.

Studio lifecycle routes live in `studio/memory.ts`. GET `/api/studio/memory` lists the
owner's archived and revoked facts under the live scope ACL. POST to the same path
with `/:id` accepts `expectedRevision` and `action` (archive, revoke, delete or restore).
Archive and revoke suspend descendants too. Only archived rows can return.
Restore checks scope, expiration, task state and the active parent revision before
testing and again before publication. A changed parent is reported in `changed`.
The Studio recheck executor receives a `memory:<id>` fingerprint, remaining UTC
budget and the archived fact. A missing executor, exhausted budget, failed test
or concurrent change leaves the archive inactive. Inaccessible facts return 404.

Under `VC_USER_MEMORY=1`, dispatch records fact-to-turn references in
`memory_turn_refs`. Suspension and erasure remove linked attempt and stage
snapshots and unreferenced blobs. Deletion also clears category and source data
across revisions, anonymizes recheck spend and removes the references.
These operations are synchronous with the mutation. There is no cleanup timer.

Persistent databases use an append-only deletion journal. The default file is
`<database filename>.memory-deletions`, initialized with a UUID. Keep it on
durable storage and preserve the latest journal independently of database backups.
`VC_MEMORY_JOURNAL` or `DbDeps.memoryJournalPath` selects an existing journal
(for a new deployment, a UUID followed by a newline). Processes sharing PostgreSQL
must use the same persistent journal. Never roll it back with the database.
Deletion syncs owner and fact ID before erasure. Database readiness waits for
idempotent replay. A missing registered journal, UUID mismatch or malformed entry
fails startup. See `studio/memory.test.ts` for the SQLite restore exercise.

### Knowledge module lifecycle

`packages/knowledge` (`@voicechat/knowledge`) owns Markdown indexing, search,
scoped visibility, source snapshot lifecycle, auto-context and the KB MCP
definitions (`search`, `document`, `topics`). It has no imports from Core and
does not open files, databases, Git processes or model connections itself.
Core's `kb/` entry points retain source-compatible wrappers around the package;
REST routes, MCP HTTP transport, operational tools and research orchestration
remain in Core. The source wrappers use relative workspace imports so the
existing `tsx` launch does not depend on a generated JavaScript build.

The explicit host ports are:

| Port | Core implementation | Responsibility |
| --- | --- | --- |
| `KbFiles` | `kb/files.ts`: `kbFiles` | Markdown listing, configuration/document reads and existence checks |
| `KbGit` | `kb/sources.ts`: `createKbGit` | Credential lookup, sparse checkout, bounded fetch and docs-path validation |
| `KbScopedStore` | `kb/scoped.ts`: `createKbScopedStore` | Stored document generation/rows and authorized project repository lookup |
| `KbSemanticReranker` | `kb/reranker.ts`: `LlmKbReranker` inside `kb/guardedReranker.ts` | Model execution, at most 6 s; a failure is logged as `[kb] reranker failed` and pauses it for 10 minutes; package search retains its lexical fallback |
| `KbView` / `KbAccess<Viewer>` | `kb/access.ts`, `kb/rpc.ts` | Host identity, current membership and write permissions; request filters only narrow visibility |
| `KbDocumentStore` | `kb/rpc.ts` | Persistent document lookup, save and delete through `db.kb` |
| `KbRpcPorts.usage` | `kb/rpc.ts` | Authorized conversation/project/run/task usage reports |
| `KbUsageTracker` | `kb/usage.ts` | MCP delivery telemetry and Core event publication |

`DELETE /api/uploads/:id` removes an attachment that was taken out of an unsent draft: only the owner,
and only while no message of the conversation (any state or branch, `conversationAttachments`) uses the
file; otherwise 409 `upload_in_use`. A storage-backed upload deletes the file from the chat space, so the
quota is released at once.

Records of conversation uploads are durable (`chat_uploads`, written by `UploadStore.track`, loaded at start
by `hydrate`), so a draft attachment can be sent or removed after a Core restart. `draftUploads.ts` sweeps
attachments of abandoned drafts 30 s after start and then hourly: an upload older than
`VC_DRAFT_UPLOAD_MAX_AGE_HOURS` (default 24, `0` turns the sweep off) that no message of its conversation
uses is deleted from the chat space together with its record. Whether an upload is bound is derived from
the messages at sweep time (queued turns, edits and branches included), not stored as a flag. Only files
with an upload record are touched, so files put into a chat space through the storage panel are safe; a
upload whose conversation is gone only loses its record, a bound upload keeps it. Machine and server
uploads are reported but not deleted. Storage errors are logged and retried by the next sweep.

`GET /api/conversations/:id/draft-uploads` returns `{ uploads }` — the uploads of the conversation that no
message uses yet (`conversationDraftUploads`), so the composer can restore a draft after a page reload.
Deleting a conversation (`conversationDeleted` → `removeConversationUploads`) removes its upload records
at once and, in the background, the files Core stored for them on the server or on a machine (5 s per
machine call; an offline machine keeps the file). Only files with an upload record are removed; records of
bound uploads are kept by the sweep for exactly this purpose.

`POST /api/uploads` refuses a body whose declared `Content-Length` already exceeds the attachment limit
in `onRequest` (`declaredUploadTooLarge`: 413 `file_too_large`, `connection: close`). Without the early
refusal the server drains the whole oversized body before the client reads the answer. A message or a
command addressed to a missing conversation answers `CONVERSATION_GONE` («Беседа не найдена или удалена.»):
404 on `POST /api/conversations/:id/messages` (`code: conversation_not_found`; `error` carries the text, because
clients pinned to older contracts print `error` as it is), `claude.error` over WebSocket.

The note about unreadable attachments of a tool-free turn (`inlineAttachmentsPrompt`) depends on why the
turn has no tools: `no-tools` (the user chose Chat or Required) may advise Workspace; `server-no-tools`
(`VC_CHAT_TEXT_ONLY`, model API stand) says the server cannot read such files and forbids that advice.

Turn attachments and the executor body: a turn with tools sends files inside the run request (runner body
limit 32 MiB). When the attachments of a turn exceed `EXECUTOR_ATTACHMENT_BASE64_BUDGET` (24 MiB of
base64) they degrade to the prompt form of tool-free turns (`inlineAttachmentsPrompt(…, 'oversize')`):
small text files inline, the rest named with the reason. `RemoteLlmClient` refuses a body above
`maxBodyBytes` before dispatch (30 MiB for a runner, just under 1 MiB for a model API stand) and words an
executor 413 the same way («Вложения слишком велики для этого режима: X МБ при лимите Y МБ»).

Automatic context injection (`buildKbAutoContext`, chat turns and CI runs) sets `KbView.lexicalOnly`
and never calls the reranker: it is a separate model run of 3.5–5 s in front of every Workspace and
Make turn, and on production it lowered the share of injected turns. Explicit `kb:search` calls keep it.

`createInProcessKbRpc` implements every method in Shared's B01
`KB_SERVICE_RPC` registry. `createLocalKbRpc` binds concrete database/access
adapters and `server.ts` exposes it as the `kbRpc` Fastify decorator. The host
supplies the authenticated user ID separately from the decoded request; live
identity and membership checks protect writes and scoped reads. The contract
test in `kb/rpc.test.ts` runs the registry against the package with real
in-memory SQL storage, including all usage targets and denied access.
This extraction adds no remote listener or deployment requirement.

`server.ts` builds `ModuleKnowledgeBaseService` from `config.kbRoot`,
`config.dataDir`, optional `config.kbModules` (`VC_KB_MODULES`) and
`config.kbRefreshMs` (`VC_KB_REFRESH_MS`, default 600000). The source-file fallback
is `kb-modules.json` under the data directory. `ScopedKnowledgeBase` wraps the
file modules and retains the existing database visibility checks. It forwards
module status/refresh and resolves the current authorized project's repository
for auto-context preference.

The concrete Git adapter in `kb/sources.ts` uses depth-one fetch, non-cone
sparse checkout and the existing Git credential helper or GitHub integration
token. `BuildOptions.kbCredentials` injects credential lookup for deployments
and tests; `BuildOptions.kbService` still replaces the complete file source.
Per-module refresh promises serialize updates, and complete in-memory snapshots
are swapped only after successful indexing. Failures preserve the previous
snapshot and expose only constant failure reasons. The timer is unreferenced;
Fastify's `onClose` clears it and waits for bounded in-flight operations.

`kb/routes.ts` serves `/api/kb/modules` and admin-only
`POST /api/kb/modules/:id/refresh`. Module filters flow through REST, MCP and
the scoped engine without changing `kb/access.ts`. File IDs are namespaced by
module and relative Markdown path; legacy Core IDs remain read aliases.
See [repository module configuration](features/project-knowledge-base.md#repository-modules).

### Exec stream memory limits

`internal/execStream.ts` splits output into at most 64 Ki UTF-16 code units
without splitting surrogate pairs before JSON serialization. Slow HTTP consumers
have an 8 MiB high-water / 1 MiB low-water queue; excess output is counted and
reported with a drop marker, and terminal results wait for capacity.
This is bounded load shedding, not lossless producer pause/resume.
`AgentRegistry.execStream` forwards chunks without accumulating output.

The HTTP client rejects NDJSON records above 2 MiB (including unfinished records),
retains at most 200 characters of an HTTP error body and closes the producer on
oversized records or invalid JSON. Normal exec output is capped at 200 KiB in
the registry; the record limit allows worst-case JSON escaping.
Tests cover slow consumers, a single 50 MiB chunk, endless error responses,
malformed/oversized records, cancellation and terminal result delivery.

### HTTP response compression

`server.ts` registers `httpCompression.ts` before Core routes. The
`@fastify/compress` response hook negotiates Brotli (`br`) or gzip using
`Accept-Encoding` for buffered JSON (including `application/*+json`) and text
responses under `/api` and `/internal`, strictly above 1024 bytes. Existing
route hooks still run; `compress: false` remains an explicit route opt-out.
Request decompression is disabled.

Static responses use a separate `staticCompression.ts` hook for JS, CSS, HTML,
JSON, SVG and source maps under `/assets/`, `/applications/:id/` and
`/ui/releases/`. It negotiates br/gzip (including quality weights), adds
`Vary: Accept-Encoding` for identity and compressed responses, and sets the
compressed `Content-Length`. Range, partial, already encoded and SSE responses
are excluded; HEAD remains identity. Only these static routes may have their
file streams consumed, with a known length capped at 32 MiB; buffered files
have the same size cap. API streams are never consumed by this hook.

Each server owns a 64 MiB LRU of compressed buffers keyed by SHA-256 of source
bytes and encoding. Repeated and concurrent requests reuse compression work;
changed source bytes cannot reuse stale output. Files are still read on cache
hits. At four pending compression jobs, additional requests fall back to
identity. Brotli uses quality 5. Strong ETags become weak for compressed bodies
and compressed responses omit `Accept-Ranges`. Application frontend MIME types
also include HTML and source maps. `staticCompression.test.ts` exercises real
frontend/file routes, decoding, identity lengths, cache reuse/invalidation,
cache budget, negotiation, Range and conditional responses.

Compression skips WebSocket upgrades, Range requests and partial responses,
already encoded responses, media and archive MIME types, SSE, and all Node/Web
stream payloads. Exec-stream, tunnel, preview and recorder paths and logs with
a `follow` query parameter are also excluded even if their payload is buffered.
Only compressed responses lose `Content-Length`; identity responses retain
their normal headers. Streams are never buffered to determine their size.
`httpCompression.test.ts` checks encoding negotiation, decompression round-trips,
the byte threshold, exclusions and header preservation without listening on a port.

`index.ts` загружает `ServerConfig`, создаёт каталоги/SQLite, CLI-клиенты, STT/TTS engines и вызывает `buildServer()`, затем `listen()`. `server.ts` не слушает порт и подходит для тестов.

`BuildOptions` позволяет внедрить `db`, `claude`, `codex`, `sttEngine`, `ttsEngine`, `createWsHandlers`, `sessionSecret` и конфигурацию. По умолчанию `server.ts` сам решает, чем будут `claude`/`codex`: локальным `spawn`-клиентом или `RemoteLlmClient` поверх HTTP. Тем же конфигом он поднимает `RunnerFsClient`, если заданы `VC_LLM_RUNNER_CLAUDE_URL` и/или `VC_LLM_RUNNER_CODEX_URL`: это отдельный HTTP-клиент для профильных файловых API исполнителя. Новый внешний процесс/ресурс должен получить такую точку инъекции; иначе unit/integration-тест случайно запустит реальный CLI или затронет диск.

Порядок регистрации: auth/public guard, REST, admin/projects/agents/KB, gateway/MCP, websocket plugin и статические файлы. `/api/*` по умолчанию требует bearer token; исключения перечислены централизованно в `isPublic`. Нельзя делать новый публичный route побочным эффектом порядка plugins.

## In-memory maintenance gate

Each `buildServer()` owns a `Maintenance` instance. `POST /internal/maintenance`
accepts `{readOnly: boolean, reason: string}` (reason at most 1024 characters).
It uses the internal route's existing `admin.rpc` service grant in managed mode;
legacy mode requires `VC_INTERNAL_TOKEN`. User credentials alone cannot toggle
it. Disabling clears the reason. Nothing is persisted, so restart starts writable.

The global `onRequest` hook returns HTTP 503 `{error: "read_only", reason}` for
non-GET/HEAD/OPTIONS requests to `/api` and `/api/*`, before route handlers,
authentication or proxy forwarding. Reads and `/api/health` stay available.
`GET /api/health` always returns HTTP 200 with `Cache-Control: no-store`,
including while maintenance is enabled. Its JSON contract is unchanged: the live
`readOnly` and `reason` come from the process-local maintenance snapshot,
`application` comes from `applicationRuntimeMetadata('core', process.env)`, and
`ok` plus release metadata retain their existing sources in `server.ts`.
`maintenance.test.ts` verifies the complete body, status and cache header in
both writable and read-only modes (TC-1/TC-2). Internal maintenance remains
reachable for rollback.

`attachWs` checks the same live state on existing and new chat connections,
including queued and binary audio frames. Write frames receive JSON
`{status: 503, error: "read_only", reason}` (an established WebSocket cannot send
an HTTP status). The connection and outgoing updates stay open. An explicit
allowlist preserves chat handshake and board/CI/session-tail read subscriptions;
unknown commands fail closed. The gate stops new client commands, not jobs
already executing, agent callbacks, or writes through internal module RPC.
Operators must quiesce those writers before the final migration snapshot.

## HTTP-поверхность

### Identity OAuth session bootstrap

`server.ts` calls `registerCoreOAuth` before registering the global auth guard.
In OAuth mode the encapsulated Identity registration sets `sessionAuthenticate`
to `oauth.authenticate` and returns without calling legacy `registerAuth`.
Therefore `auth/oauth.ts` owns the compatibility session bootstrap routes;
registering them only through `registerAuth` would leave Core UI's
`GET /api/session/me` unregistered and cause repeated sign-in redirects.

The session routes explicitly call the OAuth adapter because `/api/session/*`
is excluded from the global guard. The adapter verifies credentials with the
pinned auth client, then checks the current Identity user and claimed tenant
through `db.identity`. It preserves the account-derived role/context and the
optional `mustChangePassword` flag. The me handler returns the current user's
notices and the cookie session's CSRF token without exposing access tokens.
See [REST bootstrap responses and explicit rejections](protocol.md#rest).

`auth/oauth.integration.test.ts` exercises login and callback with the issued
cookie, compares the user to legacy `resolveUser`, and covers missing/invalid
sessions, CSRF, blocked users and absent account access. Legacy REST integration
coverage remains in `routes/rest.auth.test.ts`.

`auth/oauth.test.ts` also advances the clock before the code callback and
requires five authenticated cookie/CSRF Storage probes to return 200. Its signed
JWT fixtures retain a fixed expiration so the exchange stub's subject-token
lookup survives second boundaries; see [OAuth fixtures](data-auth.md#identity-oauth-mode).

### Chat message service data

Completed response diagnostics live in `message_service_data` (message primary
key with cascading deletion, conversation id, activity, request and creation time).
Both SQLite and generated PostgreSQL schema create the table at startup.
ChatRepo writes diagnostics and lightweight message metadata in one transaction,
including partial/interrupted turns and Desktop imports. Each serialized activity
entry is capped at 64 KiB; oversized fields carry a truncation marker.
Requests retain the actual prompt plus messageCount/lastMessageId, never a copy
of conversation texts. Legacy request.messages is discarded during migration.

Startup schedules batches of at most 50 message ids with a 100 ms pause; it does
not await the backfill before serving. A keyset cursor avoids rescanning previous
ids. Each batch reads one legacy meta at a time under message row locks, writes
diagnostics, then removes the old keys in the same transaction. Restarting is
idempotent; shutdown cancels the timer and waits for the in-flight batch.
SQLite batches share the public repository serialization lane with requests.

History queries project legacy activity/request out in SQL even before backfill.
REST history, writes and both metadata fields of chat.message/claude.done always
exclude activity and request, regardless of loadServiceData. Lightweight metadata
retains model, permissionMode, token counts, duration and serviceData byte counts.
Live activity remains available. Turn startup uses a point query for the latest
user message, role/text-only cold-start history and a count/id summary. Attachment
checks read text/attachments only; context inspection loads only the last reply's
request rather than diagnostics for the entire conversation. Context growth uses a
bounded SQL projection of model/provider/promptChars/resumed for ten replies; it
never transfers their prompts or activity.

`GET /api/conversations/:id/messages/:messageId/service-data` returns the stored
`activity` and `request` for one published message. It applies the same owner and
scope/project checks as the conversation GET; disabled loading returns 409,
inaccessible conversations and missing messages return 404. The repository reads
the separate row with a legacy metadata fallback before migration. The setting
continues to gate this explicit diagnostic endpoint, not history projection.
Metadata PATCH merges top-level fields under a database row lock, preserving
stored activity/request when a client updates only `taskLaunches`. An echoed
projection's `serviceData` marker and reduced request never replace stored diagnostics.

Группы маршрутов:

| Группа | Назначение |
|---|---|
| health/session | Health, login, me, logout. |
| conversations/messages | CRUD, поиск, настройка проекта/status, редактирование сообщений, desktop migration. |
| settings/system | Пользовательские настройки, capabilities CPU/RAM. |
| STT/TTS | Статус, каталог, скачивание/удаление моделей и голосов. |
| uploads/files | Вложения и ограниченное чтение файлов, созданных CLI; при вынесенном исполнителе чтение картинок идёт через его `/v1/files/read`. |
| LLM tooling | MCP list, login status, Claude Code/Codex sessions и resume; `/api/auth/status`, `/api/cc/*`, `/api/cx/*` проксируются в файловые/auth API исполнителя. |
| agents | CRUD машин, token/policy/update/install bundles, exec и файловые операции. |
| admin | Пользователи, роли, блокировка, deny-list моделей, read-only просмотр машин/истории, user/global usage, LLM engines/health и model prices. Личные usage/access остаются вне admin domain. |
| projects | Проекты, участники, машины, default machine, канбан columns/tasks. |
| KB | Status, topics, lexical/semantic search, context и чтение документа. |
| preview | Same-origin прокси внешнего HTTP/HTTPS-сайта для iframe. |

### Серверный снимок контекста разговора

На стенде Context поле turnSizes[].sourceVersions содержит SHA-256 по категориям
из сохранённого TurnRequestInfo. ChatRepo.recentRequestSizes читает до десяти
опубликованных ответов с запросами из message_service_data и старого meta.
Неизвестные ключи и некорректные отпечатки отбрасываются. Перезапись старых
сообщений для миграции не требуется.

knowledge учитывает режим БЗ и текст автоподборки. environment учитывает цель,
рабочий каталог, режим, политику, навыки и ограничения. methods и outputs
относятся к полному ответу tools/list обычного хода. Порядок методов и ключей
объектов не влияет на версию. При неполном ответе версий каталога нет.
review учитывает набор контрактов отправленных файловых проверок, включая
назначенные пути и форму ответа. Отпечатки служат для сравнения и не содержат
данных, из которых можно восстановить окружение или содержимое БЗ.

`conversations.assistant_mode` defaults to `workspace`, including migrated rows.
The Shared modes are `chat`, `workspace`, `make`, `console` and `operator`.
The chat repository preserves `operator` when reading the stored row.
Both the context snapshot
and `turns.ts` use `isWorkspaceAssistantMode`: Chat excludes workspace context,
KB, skills, machine execution and workspace MCP tools. Normally it sends
`textOnly: true`; owned storage attachments instead use `toolOnly: true` with
only the conversation file reader (including Required). This exception does not
enable the history search tools or workspace context. Workspace and Make retain extended context with the existing authority
checks. The built-in `mode:required` configuration uses Chat plus the
`required-only` disabled-context marker, while its editable base set lives in
`Settings.requiredContextItems`. Workspace, Chat and user presets inherit that
set. `isContextDisabled` gives inherited Required items precedence over both the
marker and per-conversation disables, the context mutation route rejects attempts
to disable them, and `turns.ts` computes the same effective set for the actual
run. Changing Required therefore affects existing inheriting conversations without
rewriting their rows. When Required itself is active, the marker disables every
other configurable source dynamically; non-toggleable platform/application
instructions, history and the current message remain. Settings presets may carry
a mode and description; Make conversation creation selects Make mode independently
of the ordinary-chat default and does not inherit the required-only marker.

For `operator`, the conversation PATCH and context configuration handlers
read the caller's current role from Identity before allowing the mode.
`prompt/chatInstructionFilter.ts` adds the `operator-mode` instruction.
In a project chat, `turns.ts` can enable board coordination without a Kanban
widget snapshot. The KB MCP server registers operator tools only when
`operatorContext` verifies an active admin who owns the project. Its guard
binds one-time confirmations to the user, project, conversation, tool and arguments.
It removes the confirmation code and redacts sensitive values before writing
to `operator_journal`.

The read-only `prod_disk` tool uses `prodOps(['disk'])`. Core checks access to the
configured production agent before running `/usr/local/lib/voicechat/prod-ops.sh disk`
and parses the last output line as JSON. A missing agent configuration returns
`prod_agent_unconfigured`. Only a non-timeout JSON error `usage` triggers
`legacyDiskProbe` once on the same agent. The final result must exit successfully
without timing out and include nonnegative integer `freeBytes` and `usedBytes`
and a nonempty string or null for `dockerImagesSize`. Otherwise MCP returns
`prod_disk_measurement_failed` with a reason and exit code.
`OPERATOR_INSTRUCTIONS` stops deployment on failure or below 10 GB free.

### Machine stands in chat

The chat KB MCP registers machine tools on active, writable conversation turns with the
machine service, independently of operator mode. When a user says that a stand runs
on machine X, call `machine_stands`; if discovery returns several stands, ask which
one to use, then call `stand_attach` with its name, folder or UI port. The attachment
is stored in `conversations.machine_stand_json`, so later turns and newly created MCP
sessions recover it. `stand_detach` clears it. Calls that need a stand return
`stand_not_attached` until attachment; the registration and dispatch flow is in
`apps/server/src/kb/machineStands.ts`.

The agent-side program in `apps/server/src/kb/standAgent.ts` runs through the existing
POSIX command channel. It examines `~/.sislexa/dev` and
`~/.sislexa/stands/*/mode.json`, checks loopback health, and reports Git state from
`src`, `repos` and `run/*.source.json` roots. The local launcher records `corePort`
and `uiPort` in `mode.json` and generates `run.sh` for named stands without a custom
script. Older launchers can be inspected via pid files and `lsof`.

With a binding, ordinary workspace turns select the bound agent and expose the stand
folder as the remote MCP working directory. `make_stands` describes that checkout
instead of looking up a production Make conversation. `stand_sync_dev` fetches
`origin/dev` and attempts only fast-forward merges in clean, attached branches;
`stand_control` passes the action and optional service to `run.sh`.
`stand_conversations` searches IDs and titles in the stand's separate database,
including Make scope, and `stand_conversation_read` returns its recent messages.
Both go through the agent to `GET /internal/stand/conversations` on the stand Core's
loopback address rather than querying the production database. See
[the route contract](protocol.md#local-stand-conversations) and
[access rules](data-auth.md#machine-stand-access).

### Operator Make stands

After `pr_merge` into dev, run `stand_sync_dev` (act) with the Make
`conversationId`, then verify with `make_stands`. Optional `standIds` restricts
the selection. Only Make supplies checkout folders. The POSIX shell loop skips
dirty copies and unfinished Git operations, fetches origin, fast-forwards to
origin/dev or merges divergent histories, and aborts a conflicting merge after
collecting the unmerged paths. Each repository reports before/after SHAs and
its result. Offline machines and unsupported paths are reported separately.
Nothing is pushed. Unless `restart: false`, a changed stand gets one restart
request followed by status. User stands use Make stop/start/status. Bound
stands use the Core Make adapter's internal restart option on status under the
write lock. It restarts project previews or reapplies live to existing conversation
worktrees without branch preparation, then refreshes the binding through
`POST /api/make/:id/stand` with `op: status`. Startup may still be in progress.

For a user's Make conversation, `make_stands` calls `makeStands` in `server.ts`
to read the stand list and optional bound stand as that user, then reports working
copy state per stand. By default it checks Git state on accessible stand machines
using local refs. Pass `git: false` to skip remote Git checks. For merge readiness,
`OPERATOR_INSTRUCTIONS` directs the operator to use `make_stands` to locate the
stand checkout containing the changes, verify that it has `node_modules`, and run
`npm run typecheck` plus `npm run test:files -- <changed test files>` there without
calling Vitest directly. Missing dependencies leave the checks unrun; the response
distinguishes passed, failed and unrun checks. See
[operator checks](features/kb-usage.md).

`OPERATOR_INSTRUCTIONS` also covers the gaps found by the four-model production run of 2026-12-19:
the current repository copy (machine and folder) comes from `operator_notes`, a missing file leads to
listing the clones instead of stopping, a failing `prod_disk` falls back to `release_preflight` as an
indirect measurement, a browser refusal yields the `#/web-reader/<chat id>` link plus `prod_smoke`,
answers carry exact numbers and ids, a list of exactly the limit size is reported as "at least N", and
day periods use the owner's time zone.

After confirmation, `prod_service_switch` passes the validated service and image to
`prod-ops.sh switch`. The host resolves the running container's Compose chain and checks
the effective image before replacing a release pin or the Storage environment setting.
See [Operator mode](features/kb-usage.md) for source selection, backup and rollback.

Core shares one in-memory `OperatorConfirmations` instance across MCP turns; the
implementation is in `apps/server/src/operator/operatorMcp.ts`. The guard records the latest
user message ID at issuance. Submitting the code while that message is still the latest returns
`awaiting_user` without consuming it. For `package_release`, `image_build_push`,
`release_train_start`, `release_train_resume`, `release_deploy` and `prod_service_switch`, an identical request
without a code recovers the pending challenge for the same user, project, conversation, tool
and argument hash. A different argument set cannot redeem or recover the original challenge.

For `release_deploy`, the guard hashes the verified version, SHA and build agent
along with the release ID. The summary shows the version, ID and SHA. With a
single request, the owner can send the exact suggested reply “Да, подтверждаю
деплой x.y.z” using the displayed version. With competing requests the operator
suggests the full summary confirmation below.

Recovery preserves the original ten-minute deadline, starts no job and adds no duplicate
journal entry. Core checks the latest user reply both on recovery and on submission. A refusal,
question or conditional answer keeps the request waiting. A standalone “да” suffices when no
different resumable request competes in the same scope. Otherwise the owner must send
“Подтверждаю: ” followed by the exact action summary. Storage also accepts the image-specific
phrases in `IMAGE_APPROVAL`. Redeeming a code synchronously marks every other pending action
for the same user, project and conversation with that reply ID, so each remaining action needs
a newer reply.

Before issuing or recovering a Core UI `package_release` code, the operator binds the
authorized build agent (explicit or from the journal) to the request. A 20-second
shell probe checks only `-f` and `-x` on `~/.sislexa/bin/sislexa-release-train-launcher`.
It never invokes the launcher or selects a replacement machine. An offline agent
returns `machine_offline`; a 20-second timeout returns `launcher_timeout`; exit 127
means `launcher_missing`, exit 126 means `launcher_not_executable`, and an exec
exception or other nonzero probe result means `launcher_unavailable`. Probe failure
returns no code.

After approval, success requires exit zero and a final JSON line with kind `core-ui`
and a job ID matching the release-train format, returned as both `id` and `trainId`.
A launcher timeout remains `launcher_timeout`; exit 127 and 126 keep the missing and
permission diagnostics. The operator passes through only the declared Core UI errors
and a validated ID for `job_running`; malformed JSON, an unexpected error or field,
a nonzero unexplained exit, the wrong kind or a missing/invalid ID yields
`launcher_invalid_response`. Raw launcher output and extra fields never reach the
reply or operator journal. A successful `release_preflight` does not check this file.

Before issuing or recovering a Storage confirmation, `image_build_push` resolves the
authorized build machine and checks the executable launcher, Docker CLI, Docker API
(`docker info`) and Buildx (`docker buildx version`) through the agent with a 20-second
timeout. The check starts no services. It relies on `docker info` and the agent's
active Docker context rather than hard-coding `~/.docker/run/docker.sock` or another
socket path. Failure returns the agent ID and a diagnostic without a code; exit codes
127, 126, 1 and 2 identify the launcher, Docker CLI, Docker API and Buildx respectively,
while timeout and unexpected agent failures have separate generic diagnostics. The
resolved agent ID is bound to the confirmation even when selected from the journal.
`release_preflight` checks ReleaseBridge and does not establish this builder readiness.
Only `image_build_push` uses the probe, so Core UI publishing and other operations that
do not require Docker remain independent.

On a GitHub 404, `repo_changes` returns `github_404` with the repository, base
and a hint to check the pinned commit and the `dev` branch.
Core UI is compared from the `@sislexa/core-ui` pin and reported as `core-ui`; the
legacy `@voicechat/chat-app` pin of the same repository is skipped because Core UI
releases do not advance it. Release `core-ui` with `package_release`, not the train.
See [operator tools](features/kb-usage.md#режим-оператор).

Before calling the confirmation guard, `release_train_start` expands each `voice`
entry to `stt-runner` followed by `tts-runner`, then removes duplicate application
IDs in first-seen order (`apps/server/src/operator/operatorMcp.ts`). Use `["core"]`
for Core alone. Application releases already include Core, so mixing `core` with
other IDs returns `invalid_applications` before the guard issues or redeems a code.
The confirmation summary, arguments bound to the code and launcher all use the same
ordered list. Consequently, the guard accepts the equivalent explicit normalized
list in the same order when redeeming a code issued for input containing `voice`;
`apps/server/src/operator/operatorMcp.test.ts` covers this binding and a mixed list.

`POST /api/conversations/:id/context-configuration` (`REST.conversationContextConfiguration`) applies a
mode or a preset in one request: body `{ assistantMode, disabled? }` or `{ requiredOnly: true }`. The
assistant mode and the whole disabled list (`replaceConversationDisabledContext`, one `UPDATE`) are
written together, so the last request wins. A client that applies Required with one
`context/:itemId` request per block needs about 12 s on production, and a switch back during that
time interleaves with it and leaves the marker with every block disabled; clients must use the
single request. While the marker is set, `context/:itemId` with `enabled: false` returns the snapshot
(the block is already off); enabling a block is still rejected.

Stop keeps the stopped answer even when no text arrived (`cancelTurn` in `turns.ts`): the empty
message carries `meta.stopped` and stays out of the next prompt. A tool-free turn (Chat, Required,
model API) does not record `permissionMode` in its request details; the runner still receives it
because Codex uses it as the sandbox.

Защищённый `GET /api/conversations/:id/context-snapshot` в `apps/server/src/routes/rest.ts` формирует preview сохранённого контекста следующего хода. Effective LLM разрешается атомарно по цепочке: явные provider/model разговора → собственная `ci_llm_config` привязанного проекта → пользовательские настройки. Проектная конфигурация читается только при отсутствии override provider разговора; если выбранный уровень не задаёт модель, fallback берётся из пользовательской модели соответствующего provider.

Одна вычисленная пара попадает и в `summary`, и в элемент `llm` группы `conversation`. Для элемента сервер ставит `source` соответственно «Разговор», «Проект» или «Настройки пользователя», а `explanation` различает явное переопределение и наследование с конкретного уровня. Контрактные сценарии приоритета и наследования закреплены в `apps/server/src/routes/rest.test.ts`.

## WebSocket `/ws`

Board, QA, repository and release events are gated by `board.canAccess` (one
`project_members` lookup). Until 2026-12-29 the gate built the whole board, three
queries per CI run, for every event in every open socket.

The transport `open` event precedes authenticated session setup. `claude.active`
confirms the turn subscription, but Kanban notification subscriptions are added
only after `resumeQueues` and the agents-list await. `eventsDelivery.test.ts`
waits for the `agents` snapshot, whose synchronous continuation installs the
remaining subscriptions, before publishing a Kanban event. Expected notification
frames are awaited with `vi.waitFor`; teardown awaits `db.close()`.

`attachWs` installs message and close listeners before awaiting asynchronous
`onOpen`. A single initialization barrier keeps commands queued until session
subscriptions and queue recovery finish. Authentication-buffered frames enter
that same queue first through `initialFrames`; replaying them after `attachWs`
would reorder them behind frames received during setup. Failed initialization
closes the socket without dispatching queued commands. A disconnect during setup
runs cleanup once setup settles, avoiding subscriptions left behind by an early
close. Regression tests cover ordering, initialization failure and early close.

`ws.ts` отвечает только за framing и routing: JSON управляющие сообщения, binary PCM, lifecycle сокета. `createSession()` создаёт per-connection handlers и владеет STT/TTS session, подписками tail, PTY relay и cleanup. Общая `UserFrameHub` подписывает каждую браузерную сессию и фильтрует публикации по аутентифицированному `userId`.

После успешного `db.chat.addMessage`, атомарного создания draft-разговора или обновления meta REST публикует `chat.message` через процесс-глобальный `UserFrameHub`. Кадр содержит `conversationId` и полный сохранённый `Message`, адресуется по аутентифицированному `userId` и поэтому приходит всем активным соединениям владельца, включая источник, но не другому аккаунту. Публикации при ошибке записи нет; повтор с тем же `messageId` может повторить кадр, а клиент обязан слить его по `Message.id`. Эта публикация не зависит от старта модели или первого токена: серверные проверки двух одновременных сессий находятся в `apps/server/src/session.test.ts`.

A Codex turn that fails with `no rollout found for thread id` (the runner lost the thread, for example after its volume was recreated) clears the conversation's stored `codex:` session and re-queues the same message without marking it failed, so it runs once more in a fresh thread; a second failure follows the normal error path (`isLostCodexThread` in `turns.ts`).

`TurnManager` также публикует весь lifecycle хода и авторитетные снимки очереди всем сессиям владельца через подписку с `ownerUserId`. В `createSession.onOpen` подписка на ходы устанавливается до отправки `claude.active`, затем сессия подписывается на `UserFrameHub` до первого ожидания БД и вызывает `resumeQueues(userId)`. Поэтому reconnect получает накопленный active-turn, восстановленные из SQLite очереди и последующие `start/token/log/usage/done/error`; история сообщений остаётся авторитетным REST-снимком `conversations:get`, который клиент сливает с уже увиденными realtime-кадрами. `resumeQueues` обходит беседы области `chat` и, сверх них, все беседы пользователя с ожидающими или неудачными элементами очереди (`listTurnQueueConversationIds`): у бесед Make, Kanban и ридеров своя область, и без этого их очередь после перезагрузки страницы не приходила — неудачное сообщение выглядело отправленным без ответа.

При подключении сервер отправляет активные LLM turns. Обрыв сокета закрывает микрофон, TTS, observer-tail и PTY подписки, но не модельный turn. Все callback-и должны быть сняты в одном cleanup, иначе reconnect удвоит события. В интеграционных тестах `ws.close()` только начинает closing handshake: перед `app.close()` нужно дождаться события `close`, поскольку именно оно запускает session cleanup. Локальные Fastify, WebSocket и SQLite ресурсы регистрируются в `afterEach`, чтобы assertion или timeout не оставляли worker с живым listener.

STT session аккумулирует PCM, конвертирует в WAV и вызывает engine. TTS session сериализует запросы, возвращает аудио/ошибки и поддерживает cancel. Resource capabilities проверяются сервером до запуска тяжёлого процесса.

## Процесс-глобальные ходы

After queue admission, `turns.ts` gives preparation reads a shared 90-second
budget. On timeout Core releases the turn's tool grants, clears the reservation
or active entry, sends `claude.error` and retains failed queued requests.
After dispatch, ordinary turns have a separate 90-second wait for the first
session, init, delta, usage or activity callback. A silent run goes through
the error handler and its handle is cancelled. Look for `[turns]` with
`conversationId`, `turnId`, `stage` and `timeoutMs`. The stage
`first_model_event` identifies the post-dispatch wait.

`turns.ts` хранит по одному активному ходу на conversation id. `start()` выбирает Claude/Codex client, строит запрос с cwd/profile/MCP и подписывается на token/activity/usage. Partial хранится в памяти и транслируется всем заинтересованным соединениям.

The read-only history MCP endpoint (`/mcp/history`, tools
`mcp__history__history_search` and `mcp__history__history_get`) is attached to a
normal assistant turn with an in-memory, conversation-scoped token. Search uses
the messages full-text index but can only return published messages from that
turn's conversation, newest first; snippets are up to 300
characters around the found word, parsed by the same rules as the search. The
knowledge tool `topics` lists modules with counts; with `module` it returns pages
of 100 documents by `offset`.
Direct reads return the selected message and at most five neighbours on either
side, with every message capped at 4,000 characters. The `mcp-history` context
toggle removes the whole server. Delegated/text-only turns never receive it,
and turn completion, cancellation, or failure revokes its token. Conversations
with more than 200 published messages add a short prompt hint telling the model
to discover older details through these tools.

По завершении сервер сохраняет AI message и метаданные в SQLite, обновляет conversation и отправляет `done`. Каждый возвращаемый `Conversation` содержит серверный агрегат стоимости сохранённых AI-сообщений: `costUsd` и `costStatus` (`known`, `partial`, `unknown`). Источник расчёта — `conversationCosts` в `apps/server/src/db/repos/chat.ts`: он связывает фактический `messages.engine` и `meta.model` с `model_prices`, используя `conversations.llm_model` только как fallback модели. Обычный вход равен `max(inputTokens - cacheReadTokens, 0)`, чтение и создание кэша и output тарифицируются отдельно. AI-ход считается известным только при числовых input/output (и, если присутствуют, cache) usage и найденном тарифе для provider/model; все известны — `known`, известна лишь часть — `partial`, нет ни одного известного или AI-ходов ещё нет — `unknown`. For `partial`, `costUsd` is the subtotal of priced turns. Only `unknown` returns `null`. Legacy cached `partial` rows with a null subtotal are recomputed on read. A cached zero remains valid.

**Итог кэшируется в самой беседе** (`conversations.cost_usd`, `cost_status`, `cost_prices_stamp`, `cost_dirty`): полный агрегат сканирует все AI-сообщения беседы и разбирает JSON каждого, и на списке сайдбара это было 95% его времени (17.5 мс на 22 беседы, 353 мс на 158). Протухание ловят **триггеры** на `messages` (INSERT/UPDATE/DELETE → `cost_dirty = 1`), а не вызовы по коду: сообщения пишет десяток мест (ход, правка, откат, импорт legacy), и любое забытое давало бы устаревшую цену в списке — ошибку, которую никто не заметит. Смену прайса ловит `cost_prices_stamp` (`MAX(updated_at)` и число строк `model_prices` — второе нужно, чтобы заметить удаление цены). Триггеры снимаются в начале миграций и создаются в конце: пересборка `conversations` (DROP + RENAME) падает, пока жив триггер с телом, ссылающимся на эту таблицу. После кэша список стоит 0.6 мс на окно недели и 7 мс на все 158 бесед.

Список и поиск считают агрегаты одним batch-запросом для всех возвращаемых разговоров; одиночное чтение применяет тот же расчёт. Невалидный исторический JSON `messages.meta` изолируется через `json_valid`, а ошибка агрегации оставляет разговоры доступными со статусом `unknown`. Агрегат вычисляется из сохранённых сообщений при каждом чтении, поэтому восстанавливается после повторного открытия БД.

По cancel/error менеджер ходов снимает handle и очищает map. Пользовательский cancel после уже полученной дельты сохраняет partial как AI message с `meta.interrupted=true` и отправляет `done` с этим partial; поздний callback модели игнорируется. Тест не должен ждать пустой `done`, если мок успел отдать токен: такое ожидание держало Vitest до глобального 10-минутного timeout. Проверка identity текущего turn не позволяет позднему callback старого процесса удалить новый ход того же разговора.

For ordinary public Chat with `VC_CHAT_TEXT_ONLY=true` and Billing, Stop detaches
display while the paid executor finishes in the background. The queue remains
paused; an explicit resume is allowed only after the stable user's pending
accounting operation settles. The checks run before extracting or merging queued
messages. Shutdown waits for executor completion and reconciliation before closing
the accounting outbox. See [public Stop accounting](data-auth.md) for the scope,
uncertain-usage behavior and compatibility with hard cancellation elsewhere.

Очередь разговора хранится в SQLite и исполняется сервером по одному элементу в FIFO-порядке. Завершение, ручная остановка и ошибка активного LLM-хода освобождают слот и вызывают следующий ожидающий элемент. При ошибке исходная реплика сохраняется в очереди со статусом `failed`, но пауза не включается: автоматическая выборка `takeQueuedTurn` рассматривает только `queued`, поэтому ошибочный элемент остаётся видимым для пользователя, не запускается повторно и не блокирует последующие сообщения. Идемпотентность по `messageId` и авторитетные снимки очереди защищают от дублей при повторной отправке и realtime-подтверждении. A `claude.send` whose `messageId` is not a stored message of that conversation (any state) is refused with `claude.error` `message_not_found` before the model and the queue: the queue row references the message, and the failed insert from a later model callback used to stop the Core process. Источники — `apps/server/src/turns.ts` и методы очереди в `apps/server/src/db/database.ts`.

A queued item whose message an edit moved to another branch runs on the active branch; an item whose
message was deleted is dropped. `dispatchNext` reports its own failure to the conversation: background
callers do not await it, and an escaped error used to stop the whole server (2026-12-28).

Пользовательские CLI-профили изолированы в `dataDir/cli-users/<base64url(логин)>/...`; `cliProfiles.ts` (переехал в `apps/llm-runner/src/cli/`) создаёт HOME/config и environment. Это не контейнерный root profile. Login status читается отдельно для каждого профиля.

## SQLite и репозитории данных

Core repositories expose only operations still consumed by Core. Kanban-only
workflow methods were removed from CI, QA, tasks, environments and releases;
`QaRepo` is now an empty domain class retaining table ownership. Test-only
writers moved to `test/seed.ts`, whose `withCtx` awaits `db.ready` and uses the
port lane. These helpers seed the same SQLite/Postgres tables without exposing
unused workflow writers on production ports.

`VoiceChatDb` — синхронный адаптер `better-sqlite3`: ядро (`db/database.ts`) при создании выполняет идемпотентную DDL и миграции старых колонок и раздаёт доменные репозитории `db.chat`, `db.tasks`, `db.ci`, `db.machines`, `db.identity` и т.д. (`db/repos/<домен>.ts`, по одному владельцу на таблицу — `db/ownership.ts`). Маршруты и сервисы зовут методы адресно и асинхронно (`await db.projects.getProject(...)` — поля `db.<домен>` это `AsyncPort<Repo>`), а зависимости-интерфейсы в тестах описываются той же формой `{ projects: { getProject: async () => … } }`. Сообщения одного WS-сокета обрабатываются строго по очереди (`ws.ts`): обработчики асинхронны, а порядок `audio.start → чанки → audio.stop` — часть контракта. WAL разрешает читателям не блокировать обычную запись; foreign keys обеспечивают cascade для conversation/project children. Подробнее — [data-auth.md](data-auth.md#схема).

Таблицы: `users`, `settings`, `conversations`, `messages`, `speakers`, `agents`, `projects`, `project_members`, `project_machines`, `kanban_columns`, `tasks`. JSON-поля (`skills`, technologies, policy, message meta, settings) кодируются/декодируются на границе DB.

Составные операции проектов и reorder/move задач выполняются транзакциями. Позиции имеют REAL и могут вставляться между соседями; при исчерпании промежутков порядок нормализуется. `BoardHub` хранит только listeners и после мутации заставляет подписчиков перечитать board — сама доска остаётся в SQLite.

При первой новой БД сидируется `admin`; пароль берётся из `VC_ADMIN_PASSWORD`, пустой допустим только как явно выбранная конфигурация. Пароли хешируются `scrypt`, machine tokens — SHA-256; сырой token возвращается только при создании/регенерации.

## Uploads и файлы

`UploadStore` выдаёт вложению непрозрачный id и хранит его местоположение. Если запрос `POST /api/uploads` содержит разговор с `chat_storage_bindings`, сервер через `resolveManagedChatStorage` повторно проверяет владельца и online-состояние машины, зарегистрированный storage и marker, а затем пишет файл через `AgentRegistry.fsWrite` в `<chatRoot>/attachments`. Явный `agentId`, не совпадающий с binding, отклоняется. Для разговора без binding сохраняются совместимые режимы `<root>/.voicechat_uploads` выбранной машины и `VC_DATA_DIR/uploads` без машины; недоступный managed storage диагностируется без legacy-fallback. В prompt передаётся фактический абсолютный путь, а не клиентское имя; ограничения размера и нормализация пути применяются до записи. Реализация resolver и построения каталогов находится в `apps/server/src/uploads.ts`.

Перед ходом `TurnManager` читает удалённый файл через `fs.read`, регистрирует его байты в короткоживущем контексте `remote:image` именно для выбранного `agentId` и передаёт исполнителю как `LlmAttachment` с `preserveServerPath=true`. Контракт поля находится в `packages/shared/src/llm.ts`: runner не заменяет авторитетный путь машины временным Linux-путём в prompt, поэтому модель передаёт Windows- или POSIX-путь remote-инструментам без изменений. Для визуального анализа самим Claude/Codex CLI `apps/llm-runner/src/run/rawRun.ts` создаёт отдельную временную копию и добавляет в prompt явное соответствие «путь машины → копия runner». Каталог копии живёт до завершения, ошибки или отмены рана и затем удаляется; постоянный исходник на машине UploadStore при этом не удаляет.

Файл не кладётся в SQLite: `MessageAttachment` из `packages/shared/src/types.ts` хранит только `uploadId`, абсолютный `path`, имя, MIME-тип, размер, машину и необязательную подпись. `messages.attachments` содержит JSON такого массива; миграция добавляет колонку, а чтение отбрасывает битые или неполные элементы, чтобы старая история не ломала ленту. `POST /api/uploads` возвращает те же метаданные (включая фактический путь), после чего UI сохраняет их на пользовательской реплике через `messages:add`.

Раздел «Файлы чата» не имеет отдельного реестра и восстанавливает список из истории: `collectChatFiles` в `packages/shared/src/images.ts` берёт сохранённые вложения и корректные результаты `parseImages` из текста сообщений (служебные `image`-блоки и локальные markdown-картинки). Один физический файл определяется парой `agentId` и пути; дубли объединяются, но у элемента остаются все `messageIds`. Поэтому одинаковое имя на разных машинах не сливается, а доступность и открытие всегда проверяются на машине-источнике.

`serverFiles.ts` остаётся локальной границей безопасности для режима без вынесенного исполнителя: он разрешает чтение только внутри allowlisted roots пользовательского CLI-профиля/генерируемых данных, запрещает traversal/symlink escape, директории и файлы больше 32 MiB. Если `buildServer()` собрал `RunnerFsClient`, `routes/rest.ts` и `imageRelocate.ts` сначала идут в `/v1/files/read` исполнителя и только при отсутствии remote-режима читают локальный диск.

Для `remote:image` чтение с машины ограничено теми же 32 MiB в `apps/agent/src/fileOps.ts`. Бинарные данные `fs.read` передаются base64 в одном WebSocket-сообщении; сервер явно разрешает кадр до 48 MiB (32 MiB превращаются примерно в 42,7 MiB base64 плюс JSON), а ожидание файлового ответа агента ограничено 30 секундами. MCP-маршрут не буферизует входное HTTP-тело Fastify: его читает `StreamableHTTPServerTransport`. При поиске изображения только `ENOENT` разрешает перейти к следующему кандидату пути; таймаут, отключение машины, `fs.error` другого типа и `fs.result` без `dataBase64` возвращаются как отдельные ошибки и не маскируются сообщением «файл не найден». MIME JPEG/PNG/GIF/WebP определяется по первым 12 декодированным байтам, поэтому мост не создаёт второй полный `Buffer` крупного изображения; исходный base64 остаётся необходимым содержимым типизированного MCP `image`-блока и в текст ответа не попадает.

Изображения, созданные моделью на исполнителе, `imageRelocate.ts` переносит для managed-разговора в `<chatRoot>/.generated`; `TurnManager` перед записью заново разрешает binding и storage. Результат объявляется image-блоком с абсолютным путём машины и `agentId` binding. Ошибка managed-проверки или записи превращается в диагностику без копирования в `.generated_images`; прежнее размещение сохраняется только для разговора без binding. Источником байтов служит абстракция `readServerFile(userId, path)`, которая читает диск сервера либо профиль пользователя на исполнителе.

Локальная ретушь реализована отдельно в `imageRetouch.ts`. Sharp декодирует оригинал, валидирует rectangle/lasso и извлекает минимальный bounding crop; LLM получает вложениями только PNG crop, локальную чёрно-белую маску и необязательные референсы. Ответ обязан быть поддерживаемым растром точного размера crop; затем сервер проверяет средний перепад на внутренней границе, копирует RGBA из ответа только для белых пикселей маски и отдельным проходом сравнивает каждый пиксель вне полной маски с декодированным оригиналом. Поэтому служебный красный canvas UI в обработку не попадает. Любая ошибка генерации, формата, размера, стыка или outside-проверки прекращает запрос до `db.addMessage`. Для managed-разговора успешный PNG сохраняется через `saveRetouchedImage` в `<chatRoot>/.generated` на машине binding; сообщение получает абсолютный путь, правильный `agentId` и `MessageAttachment.retouch`. Совместимое размещение в `.generated_images` машины источника или профиля сервера применяется только без managed binding.

Явная публикация временного managed-результата выполняется `POST /api/artifacts/publish`. Маршрут принимает только непосредственный файл из `<chatRoot>/.generated` на машине binding и дополнительно требует, чтобы тот же путь с `agentId` уже встречался во вложениях или image-блоках текущего авторизованного разговора. Байты копируются в `<chatRoot>/artifacts`: занятое имя по умолчанию получает числовой суффикс, а замена разрешена лишь при `overwrite: true`. Результат сохраняется отдельным AI-сообщением и вложением; контракт находится в `packages/shared/src/imageRetouch.ts`, маршрут — в `apps/server/src/server.ts`.

Временные managed-файлы очищает `GeneratedCleanupService`: пользовательский `Settings.generatedFilesTtlDays` принимает целое значение 1–3650 и по умолчанию равен безопасным 30 дням. Один проход использует снимок TTL, перечисляет только непосредственные элементы `<chatRoot>/.generated`, удаляет лишь обычные файлы с `mtime < now - TTL` через специализированную нерекурсивную операцию агента и пропускает каталоги, симлинки, небезопасные имена, свежие файлы, ссылки актуальных сообщений и файлы под lease ретуши/публикации. `attachments`, `artifacts`, `.generated_images` и sibling-пути в обход не попадают. Ошибки binding, offline-машины и файловой системы сохраняются в `generated_cleanup_retry`; `ENOENT` считается достигнутым конечным состоянием. Итог каждого запуска — структурированные счётчики `checked`, `deleted`, `skipped`, `deferred` с `runId`.

Штатная модельная картинка хранится в AI-сообщении компактным fenced-блоком ```image с абсолютным путём, `agentId` и подписью; `MessageImage` получает её байты только при рендеринге. При наличии сохранённого provider-session следующий ход идёт через resume и в prompt попадает лишь новая реплика. После сброса/отсутствия session `TurnManager` пересобирает prompt из всех `messages.text` через `buildConversationPrompt`. При этом функция вырезает из AI-реплик корректные служебные ```image-блоки и локальные markdown-картинки через `parseImages`: это метаданные для UI, а не контекст следующего хода. Inline data-URL (`data:image/...;base64,...`) или иной base64 в тексте AI-сообщения не преобразуется и будет повторно отправлен модели. `parseImages` вырезает только локальные markdown-картинки и корректные ```image-блоки; внешние URL и data-URL остаются в markdown.

Снимок заполнения provider-thread хранится в `conversations.context_usage_json` и
публикуется как `Conversation.contextUsage`. `TurnManager` обновляет его после
завершённого хода и очищает, когда runner сообщает другой thread id. Явный
`POST /api/conversations/:id/thread/reset` атомарно очищает session и usage и
оставляет заметку в ленте; следующий ход поэтому проходит через `coldStartPrompt`
со свежим ограниченным хвостом и серверным резюме, а не через resume.

For Claude the fill is the input of the last model call of the turn (`TurnMeta.contextInputTokens`, set by
`createClaudeSink` from the per-message usage events). The result line carries the sum over all calls, so a
turn with four tool calls used to show about four times the real fill (`197 453 / 128 000` in Make).

## LLM и MCP

`ClaudeCli` и `CodexCli` реализуют общий `LlmClient` (`@voicechat/shared`, `llm.ts`): spawn, поток событий, cancel. Сами классы лежат в `apps/llm-runner/src/cli/`; сервер либо импортирует их из `@voicechat/llm-runner/cli` и спавнит локально, либо использует третью реализацию того же интерфейса — `llm/remoteClient.ts` (`RemoteLlmClient`), который шлёт ход по HTTP в контейнер-исполнитель (`POST /v1/run`, NDJSON, отмена — `DELETE /v1/run/:id`). В Docker этот transport смотрит на внутренние сервисы `runner-work` и `runner-personal`; серверный образ собственных `claude`/`codex` бинарников больше не содержит. Для соседних профильных задач у сервера есть отдельный клиент `llm/runnerFsClient.ts`: он проксирует `/api/auth/status`, `/api/cc/*`, `/api/cx/*`, `/api/files/read` и live-tail CC/Codex в `/v1/auth/status`, `/v1/fs/*` и `/v1/files/read`, переподключая SSE с `Last-Event-ID`. Разбор потока для удалённого транспорта живёт в `llm/sinks.ts`, выбор реализаций идёт по `VC_LLM_RUNNER_URL`/`VC_LLM_RUNNER_CLAUDE_URL`/`VC_LLM_RUNNER_CODEX_URL` в `config.ts`; подробности — `docs/kb/llm.md`. MCP-конфигурация Claude может включать `remoteBashMcp`, который адресует команду выбранной машине через registry.

`/mcp/remote-bash` реализован SDK MCP и предоставляет bash в рамках выбранного agent id. Он не обходит policy/version/online checks registry. База MCP-URL для исполнителя берётся из `VC_MCP_PUBLIC_BASE`, а без env остаётся loopback `http://127.0.0.1:<PORT>` — так dev и Vitest не требуют отдельной адресации. Входящий `/v1/messages` — отдельный Anthropic-compatible gateway для Claude Code: backend либо upstream HTTP, либо локальный Codex; LAN-only проверка защищает незапароленный endpoint.

Observer-модули как код живут и на сервере, и в исполнителе, но источником истины для профилей CLI в remote-режиме является исполнитель: именно он читает JSONL-сессии из `~/.claude/projects` и `~/.codex/sessions`, строит список/транскрипт и tail через watcher/SSE, а сервер только проксирует результат. Resume по-прежнему создаёт/связывает разговор, а не запускает второй backend storage.

## STT, TTS и ресурсы

`system/resources.ts` читает cgroup v1/v2 лимиты CPU/RAM с fallback на host. `capabilities.ts` сравнивает их с default или `VC_MIN_MEM_STT/TTS`. Недоступность отражается в API и блокирует запуск. The threshold describes engines inside the Core process: for a service served by a remote runner (STT/TTS Runner) it is dropped unless `VC_MIN_MEM_STT/TTS` is set explicitly (`speechMemOverrides`).

Сервер не запускает Whisper и не имеет доступа к STT-моделям. `RemoteSttClient` проксирует PCM и lifecycle в защищённый WS `stt-runner /v1/transcribe`. Недоступность runner меняет только `capabilities.stt`, не TTS или текстовый чат.

Сервер использует только `TtsClient` (`RemoteTtsClient` в runtime, `FakeTtsClient` в тестах). `ttsSession` сохраняет браузерную FIFO-очередь и прежний кадр `tts.audio`, связывает активную фразу с `runId` и отменяет её при barge-in или закрытии WebSocket. Since 2026-12-22 the session synthesizes up to three sentences ahead (`ahead`) while the current one plays and still sends `tts.audio` strictly in request order; cancel stops every run in flight. Core prepares Markdown before `splitSpeechLanguages` groups adjacent Latin and Russian words in each `tts.speak` request. Each change of script starts a separate synthesis job in the same FIFO. The splitter keeps the remaining text together after 63 boundaries. The first phrase of at least 110 characters can also split at a clause break between 24 and 90 characters (`splitFirstChunk`). For one or two Latin letters in mixed input Core sends `language=en` so the runner can select the configured English voice even below its usual three-letter threshold. Without a matching `VC_TTS_LANGUAGE_VOICES` entry the runner keeps the selected or allowed fallback voice. The session asks the runner for AAC (`audio(runId, {compressed: true})` → `?format=m4a`, ~7× smaller, decoded by browsers like WAV) and `RemoteTtsClient.wait` long-polls with `?waitMs=1500` (below the 3 s transport cap); runners without these options answer with WAV and immediate status. Before, the next sentence was created on the runner only after the previous audio was delivered, so each sentence paid the full create/poll/transfer round trip through prod (first sound ≈3.5 s, gaps 2.5–3.4 s on stands). Core marks TTS unavailable when its URL/token is missing or its periodic health probe fails; STT and text chat remain independent. Both speech clients bound transport attempts to three seconds and expose retryable `runner_unavailable` errors. See [speech availability](stt-tts.md#доступность-функций) for recovery and diagnostics.

Each `GET /api/system/capabilities` awaits both runner health checks before
evaluating the configured Whisper model. A healthy STT runner without that
model reports `model_unavailable` with `retryable: false`. TTS keeps its own
health result. The recovery test in `apps/server/src/server.test.ts` exercises
these transitions without waiting for the ten-second polling interval.

## Конфигурация

Core uses `~/.sislexa/server` unless `VC_DATA_DIR` is set. When the new path
is absent, `loadConfig` moves the entire legacy `~/.voicechat-server` directory
on first use, keeping SQLite sidecars and session secrets together. An existing
destination takes precedence without merging. An explicit `VC_DATA_DIR` skips
migration.

Приоритет путей: env → найденный артефакт монорепо (кроме Vitest) → каталог данных/default executable. Основные переменные: `PORT`, `HOST`, `VC_DATA_DIR`, `VC_MODELS_DIR`, `VC_WHISPER_CLI`, `VC_PIPER_BIN`, `VC_PIPER_ARGS`, `VC_PIPER_VOICES_DIR`, `VC_WEB_DIR`, `VC_AGENT_APP`, `VC_DESKTOP_APP`, `VC_KB_ROOT`, `VC_KB_RERANK_PROVIDER`, `VC_MCP_PUBLIC_BASE`, `VC_ADMIN_PASSWORD`, `VC_MIN_MEM_STT`, `VC_MIN_MEM_TTS`, `VC_CLAUDE_GATEWAY_BACKEND`, `VC_CLAUDE_UPSTREAM_URL`, `VC_CLAUDE_UPSTREAM_API_KEY`, `VC_CLAUDE_UPSTREAM_AUTH`, `VC_CLAUDE_MODEL_MAP`, `VC_LLM_RUNNER_URL`, `VC_LLM_RUNNER_CLAUDE_URL`, `VC_LLM_RUNNER_CODEX_URL`, `VC_LLM_RUNNER_TOKEN`, `VC_LLM_RUNNER_TIMEOUT_MS`.

Под Vitest autodiscovery отключён, чтобы тест удаления модели/голоса не затронул реальные repo assets.

## Проверка

The former conversation REST suite has five files sharing `routes/restHarness.ts`;
all 113 cases remain. Deployment frontend cases use
`deploymentApplicationsHarness.ts` from two suites (28 and 24 cases), each
case owning its server, database, temporary directory and fetch stub.
See [REST suite locations](protocol.md#rest-regression-suites),
[DB regression details](data-auth.md) and
[process termination](features/ci-runner.md#temporary-cleanup-process-registry-sk-93).

HTTP-тесты используют `app.inject()`, WS-тесты — временно слушающий Fastify и `ws` client, DB — `:memory:`. Spawn/fetch/fs/resources передаются как зависимости. Реальные Claude, Codex, Whisper и Piper в тестах не запускаются.

Гейт: `npm run -w @voicechat/server typecheck && npm run -w @voicechat/server test`.

**Валидация моков по JSON Schema (roadmap-4 п.31).** Файл коллекции `mock/**.json` может содержать `$schema`; `applyCollectionRequest` (`@shared/makeMock`) перед POST/PUT/PATCH прогоняет тело через `validateJsonSchema` (`@shared/jsonSchemaLite` — подмножество: `type`, `required`, `properties`, `enum`, `minLength/maxLength`, `minimum/maximum`, `pattern`, `format: email`, `items`, `additionalProperties: false`), для PATCH `required` игнорируется. Ошибки — ответ 422 `{ error: 'validation', issues: [{ path, message }] }`, файл не меняется. Подсказка модели (`MAKE_ASSISTANT_HINT`) описывает это поле.

**Auth-мок (roadmap-4 п.32).** Файл мока с полем `$auth` обрабатывает `applyAuthMock` (`@shared/makeMock`): `{ users: [{ username|login|email, password, … }], cookie? }` — POST сравнивает учётные данные, отвечает 200 с `user` (без пароля, слитым в объектное `$body`) и заголовком `Set-Cookie: vc_mock_session=<login>; Path=/; SameSite=Lax`, иначе 401 (не POST — 405); `{ require: true }` — без cookie 401, с ней в объектное `$body` подставляется `user: { username }`; `{ logout: true }` — 204 с `Max-Age=0`. `resolveMock` получил параметр `cookieHeader`, все три маршрута моков (GET превью, не-GET превью, публикация) передают `req.headers.cookie`; `sendMock` пробрасывает `set-cookie` как любой заголовок ответа. Это учебная имитация входа для прототипов, не защита данных.


## Канбан: только сервис `sislexa-kanban`, в ядре — порты и мост (2026-09-30)

Проекты, доска, подготовка задач, раны CI, QA-стадии, релизы, мерж-раны, автопилот, оркестрация, превью,
очистка временных ресурсов и MCP канбана/CI-команд живут только в репозитории `sislexa-kanban`. Встроенного
режима в ядре больше нет: каталоги `ci`, `merge`, `releases`, `orchestration`, `projects`, `preview`,
`cleanup`, `kanban/module.ts`, `kanban/standalone` и маршруты кластера удалены. Раньше это была вторая
копия, и она расходилась с сервисом: прод жил со старым менеджером релизов, пока исправление лежало в ядре.

В ядре остались:

- **`KanbanCore`** (`kanban/core.ts`) — что канбан берёт у *процесса* ядра: `machines` (узкий фасад
  `KanbanMachines`; `AgentRegistry` удовлетворяет ему структурно), `kb`, `uploads`, `widgets`,
  `ensureProjectMainCurrent`. Локальная реализация — `kanbanBridge/localCore.ts`, отдаётся канбану RPC
  `/internal/kanban/core` и потоковым `/internal/kanban/exec-stream`; контракт протокола — `kanban/internal.ts`.
- **`KanbanService`** (`kanban/service.ts`) — что ядро берёт у канбана: ленты ранов, доски, уведомлений
  и список живых превью. `kanbanBridge/remote.ts` воспроизводит события, которые канбан шлёт пачками на
  `/internal/kanban/events`; `kanbanBridge/offline.ts` — заглушка, когда канбан не подключён.
- **Прокси** `kanbanBridge/proxy.ts` (`KANBAN_PROXY_PREFIXES`, `KANBAN_MCP_PATH`, `CI_COMMANDS_MCP_PATH`):
  пути канбана идут только через ядро, preHandler ядра уже проверил права проекта. Свои маршруты ядра под
  этими префиксами — git-панель (`routes/projectGit.ts`), компоненты/Storybook (`routes/projectComponents.ts`),
  кадры браузерной проверки (`routes/browserShots.ts`) — конкретнее wildcard прокси и остаются у ядра.
- Слой БД целиком (миграции общей базы Postgres — у ядра) и общие контракты `@voicechat/shared`.

Переключатель — `VC_KANBAN_MODE`: `remote` (нужны `VC_KANBAN_URL`, `VC_INTERNAL_TOKEN`, `VC_MCP_SECRET` и
`VC_DB_URL`) или любое другое значение — канбан не подключён, ядро работает без доски, MCP канбана ходу
модели не выдаётся. Тесты ядра создают проекты и задачи прямо в базе (`db.projects.createProject`), а не
маршрутами канбана. Утилиты, которые ядру нужны самому, перенесены: `util/shell.ts` (`shellQuote`,
`buildShellCommand`), `db/repos/{kbHit,testStages,qaStateLogs}.ts`, `prompt/projectContext.ts`.

Гейт `kanban/boundary.test.ts` держит: каталогов и файлов кластера в ядре нет, в `kanban/` только порты,
ни один файл ядра не импортирует модули кластера, `server.ts` получает канбан только `createRemoteKanban`
или `createOfflineKanban`, и `AgentRegistry` структурно удовлетворяет `KanbanMachines`.

## Web Reader: самостоятельное приложение (2026-09-10)

`apps/web-reader` владеет прокси `/api/preview*`, переписыванием HTML/CSS/JS,
контейнером cookie и MCP `/mcp/preview`. `createReaderModule` собирает эти части;
ядро подключает его через публичный `@voicechat/web-reader` только в embedded.

`ReaderCore`, HTTP-клиент, RPC whitelist и подписанные токены вынесены в
`packages/web-reader-contracts`. `context` возвращает доступные машину, тестовых пользователей,
feature-preview окружения и проектную политику. `canUseMachine`, `machineOnline`
и `machineHttp` обращаются к реестру ядра; сам `machineHttp` повторно проверяет
доступ, поэтому прямой RPC не обходит разрешения. Контекст чужого разговора —
`null`. `projectResource` доставляет ресурсы `app.internal`, сохраняя отдельную
авторизацию вложенной страницы. `previewAction` обращается к WS relay ядра;
ключи Chromium, кадры CI и старые методы порта также остаются у владельца данных.
Локальная реализация — `apps/server/src/readerBridge/localCore.ts`.

Standalone `apps/web-reader/src/standalone/index.ts` слушает 8795. Ему нужны
`VC_CORE_URL`, `VC_INTERNAL_TOKEN`, `VC_MCP_SECRET` и адрес Playwright API
`VC_PLAYWRIGHT_READER_URL` (по умолчанию embedded API ядра). `VC_DB_URL` и общий том
ядра не нужны. Авторизация каждого API-запроса пересылается в `/internal/whoami`
с cookie/Bearer/CSRF без кэша прав. Ядро с `VC_READER_MODE=remote` и `VC_READER_URL`
проксирует `/api/preview*`, `/mcp/preview` и `/web-recorder*`; конкретные маршруты
Make сохраняют приоритет. `VC_READER_MCP_PUBLIC_BASE` переопределяет адрес MCP для
LLM; helper `reader/mcpBase.ts` общий для ядра и канбана.

Токены `createPreviewTurnTokens(mcpSecret)` живут сутки, подписаны HMAC и работают
между процессами без регистрации в памяти. WS `PreviewActionRelay` создаёт ядро;
перенос библиотеки контрактов не переносит владение его подключениями.

Web Reader требует API ядра >=1.1.0; старое ядро без `context`/`machineHttp`
отвергается при проверке манифеста. Тесты `readerBridge/readerRemote.integration.test.ts` и
`playwrightReaderBridge/remote.integration.test.ts` проверяют HTTP-границы без общей
БД. `e2e/webReaderProject.e2e.test.ts` проверяет вход и deep link собственного
проекта в embedded и отдельном процессе Reader.

## Машины: модуль `machines/module.ts` и порт `MachinesService` (2026-09-07)

The registry resolves [duplicate registrations](machines.md#подключение-и-жизненный-цикл)
before acknowledging a socket. Rejected sockets skip the connected audit and
update offer. The machines proxy forwards close 4009. The optional
`MachinesService.healthOf` supplies the agent feed and project MCP list.
The remote mirror gets health with online machine snapshots. The registry
refreshes subscribed lists when reconnects or duplicate warnings expire.

`CoreTunnel` owns a permanent logging `error` listener, so machine disconnect,
connection timeout and peer tunnel errors remain confined to the stream even
without a consumer error listener. Consumers still receive the same error;
cleanup clears timers and removes the tunnel from the registry. See
[machine lifecycle](machines.md#подключение-и-жизненный-цикл) and the regression
matrix in `agents/coreTunnel.test.ts`.

Реестр онлайн-подключений (`agents/registry.ts`), WebSocket компаньон-агентов `/agent`, REST машин и
установщиков (`routes/agents.ts`), политика команд, каталог `.sislexa/storage` по умолчанию, журнал команд, watchdog и
перенос хранилищ собираются одной функцией `createMachinesModule(deps)` (`apps/server/src/machines/module.ts`);
наружу модуль отдаёт `{ machines, commandGate }`. Потребители — сессия, ходы, `mcp/remoteBashMcp`,
`mcp/consoleMcp`, git-панель, storybook-сессии, превью, админка, канбан (через `KanbanMachines`), Make (через
`MakeCore.machineFs`) — типизированы портом **`MachinesService`** (`machines/service.ts`): публичная
поверхность реестра без `register`/`unregister`; `AgentRegistry` удовлетворяет ему структурно. Синхронные
чтения (`isOnline`, `nameOf`, `versionOf`, `telemetryOf`, `ptyLive`, …) остаются синхронными — в режиме
отдельного процесса машин их будет отдавать зеркало. Полный лог долгой команды из чата модуль пишет в
artifacts привязанного хранилища через обратный вызов ядра `chatArtifacts` (хранилища разговора — знание
ядра). Гейт `machines/boundary.test.ts`: `server.ts` не собирает машины сам, `AgentRegistry` импортируют
только модуль машин и его части. План выделения в отдельный процесс — `docs/plans/machines-service.md`.

**Self-update of supervised agents (stand-https-v1 C01, 2026-10-14).** `agents/agentScript.ts`
`servedAgent()` returns `{version, sha256}` of the bundle served at `/api/agents/script` (version from the
`@sislexa/agent` manifest, SHA-256 over the exact bytes, computed once per process); the route sends those raw
bytes and `GET /api/agents/version` returns the served version. After `agent.registered`, `agents/wsAgent.ts`
requests an automatic update for a newer served bundle when the reported supervisor
is systemd, launchd or Android. Both this path and manual handoff use
`AgentRegistry.requestUpdate`. It reuses an updating snapshot for 150 seconds
after its last change to avoid sending duplicate commands during reconnects.
The registry retains the last attempt per machine in memory across socket
replacement. The machines list and live feed expose the same optional
`updateStatus` while online or offline. The owner's GET on the update URL
returns a non-cacheable snapshot, with null before the first attempt or report.
See [agent updates](machines.md#установка-и-обновление-агента-одна-команда-на-ос).

**Dev-process relay.** `registry.devProcess(agentId, method, request)` forwards the methods of the Shared
`DevProcessRpc` registry: `devProcess.start|stop|status|logs` and, for agent 0.25+, `devProcess.stopStand
{standId}` → `{standId, state: 'stopped', stopped, gateways}` (older agents answer with `devProcess.error`).
Only response types from `DEV_PROCESS_RESPONSE_TYPES` are treated as dev results. Kanban calls it through
`POST /internal/kanban/core` with `{method: 'machines.devProcess', args: [agentId, '<devProcess method>',
request]}`; the dispatcher (`kanbanBridge/internal.ts`) rejects other method names with 400.

**Режим `VC_MACHINES_MODE=remote` (2026-09-07).** Реестр живёт в отдельном процессе машин
(`machines/standalone/index.ts`, `buildMachinesServer`, порт 8793, compose-профиль `machines`), а ядро
получает порт как `HttpMachines` (`machinesBridge/httpMachines.ts`): синхронные чтения — из зеркала, которое
процесс машин наполняет по постоянному WebSocket событий `/internal/events` (снимки машин и PTY-сессий,
события PTY, кадры владельцам, `agentReady`, журнал команд, запросы авторизации тоннелей); вызовы — RPC
`/internal/rpc` и потоковый exec `/internal/exec-stream` (общий формат `internal/execStream.ts`; пока команда
работает, сервер раз в 30 с пишет пустую строку — иначе клиент на `fetch`/undici рвёт тело через 5 минут без
данных, и молчаливая команда вроде снимка прод-базы падала с `terminated`). Ошибки
файловых операций возвращаются с кодом и восстанавливаются как `AgentFsError`; буфер PTY (`ptyBufferText`) —
полный, по RPC у процесса машин (тип у порта допускает `Promise`, консольный MCP ждёт `await`). При обрыве шины все машины
считаются offline до переподключения. Ядро переправляет в процесс машин REST машин и установщики
(`MACHINES_PROXY_PREFIXES`, `machinesBridge/proxy.ts`) и **WebSocket компаньон-агентов `/agent`** — кадр в
кадр, с исходным IP в `x-forwarded-for` (Caddy остаётся без изменений). Авторизация REST у процесса машин —
пересылкой в `/internal/whoami` ядра (`internal/forwardedAuth.ts`, общая с канбаном). Канбан и Make в этом
режиме ничего не замечают: под фасадами `KanbanMachines`/`MakeCore.machineFs` стоит тот же порт. Контракт —
`machines/internal.ts`; интеграционный тест — `machinesBridge/machinesRemote.integration.test.ts`.
Внутренний API машин (`machines/internalApi.ts`) ядро поднимает и во встроенном режиме при заданном
`VC_INTERNAL_TOKEN` — так соседи (админка) берут машины у того процесса, где живёт реестр, одним клиентом.

**Админка отдельным процессом (`VC_ADMIN_MODE=remote`, 2026-09-07).** `admin/standalone/index.ts`
(`buildAdminServer`, порт 8794, compose-профиль `admin`): `routes/admin.ts` на общей базе, авторизация —
пересылкой в ядро, машины — `HttpMachines` к `VC_MACHINES_URL` или к ядру, Make — по RPC, деплой и живое
уведомление об отзыве сессии — RPC к ядру `/internal/admin/rpc` (`admin/internal.ts`). Ядро проксирует
`/api/admin/*` (типы проектов `/api/admin/project-types*` остаются у канбана — его роуты конкретнее);
проверку роли `users:manage` делает preHandler ядра до прокси. Тест —
`admin/standalone/adminRemote.integration.test.ts`.

## Студия картинок ↔ ядро: отдельное приложение (2026-09-09)

Галереи, корзина, метаданные, API генерации/правки и публикации `/g/*` живут в
`apps/image-studio` (`@voicechat/image-studio`). `createImageStudioModule` собирает embedded,
`src/standalone/server.ts` — отдельный Fastify. Каталог `<dataDir>/image-studio` и формат файлов
прежние. UI `ImageStudioPane`, маршрут `#/images`, мосты и поллинг остаются в `packages/ui`.

Порт `ImageStudioCore` (`apps/image-studio/src/core.ts`) даёт студии сведения о разговоре
(`id`, `title`, `assistantKind` с проверкой владельца), переименование, генерацию и чтение
результата LLM. `imageStudioBridge/localCore.ts` ядра реализует его над DB/LLM и ограниченным
чтением профиля пользователя; `standalone/httpCore.ts` — через HTTP. Пакет студии не импортирует
сервер, Make, DB или исполнителей: границу проверяют тесты с обеих сторон. Настройки модели,
LLM и ретушь обычного чата остаются у ядра.

Обратный порт `ImageStudioService` — `promptContext` и `captureImages`: контекст галереи для хода
и сохранение картинок из fenced-блоков ответа. В remote ядро вызывает
`/internal/image-studio/service` и не создаёт `ImageStudioStore`. Файлы исполнителя передаются
в base64 через `readGenerated`, поэтому общий диск с профилями CLI не нужен. В compose прежний
том сохранён для доступа к существующим галереям; для другой машины достаточно перенести
каталог галерей и обеспечить HTTP-связь с ядром.

Контракт — `packages/shared/src/imageStudioInternal.ts`: короткие методы идут в
`/internal/image-studio/core`, генерация — отдельным долгим запросом
`/internal/image-studio/generate`. Отмена разрывает HTTP и останавливает LLM; `preClose` отменяет
раны и закрывает приём новых генераций, включая запросы с ещё незавершённой проверкой доступа.
Кнопка отмены возвращает 410, при остановке процесса прокси также может вернуть 503.
Бюджет генерации — 10 минут, API допускает 20 МБ JSON, внутренний запрос — четыре референса
по 12 МБ в base64. Слот генерации и лимитер пароля локальны: один экземпляр на каталог.
Авторизацию каждого приватного запроса ядро проверяет через `/internal/whoami`, включая CSRF.

Дефолт dev/desktop — `VC_IMAGE_STUDIO_MODE=embedded`; в compose — `remote`, URL
`http://image-studio:8796`, общий `VC_INTERNAL_TOKEN`. Caddy и прокси ядра сохраняют публичные
пути `/api/image-studio/*` и `/g/*`. Интеграция
`apps/server/src/imageStudioBridge/remote.integration.test.ts` проверяет embedded и remote
на реальных HTTP-портах с разными каталогами данных ядра и студии.

### Image Studio selections, version graph, and MCP (2026-09-12)

**Gallery API extensions (CHAT-455).** `POST /api/image-studio/:id/tasks`
returns a task snapshot with HTTP 202. The process owns task execution and the
existing REST active-run slot; queued work starts when that slot is released.
`GET .../tasks` restores state after a client returns, and
`DELETE .../tasks/:taskId` explicitly cancels queued/running work. Saving is the
commit boundary and cannot be cancelled through the task endpoint. Tasks expose
queued/running/saving/completed/cancelled/failed states, actual errors, and
result metadata. There are at most 50 unfinished tasks per conversation and a
bounded recent completed history. Process shutdown cancels pending/running
work; process-restart recovery is not provided. Supported generation settings
are translated into prompt instructions before invoking the existing core
generator, including the HTTP core adapter.

Queue admission in `apps/image-studio/src/routes.ts` checks the current
unfinished-task count only after asynchronous source-file validation, then
inserts the task without another await. Concurrent edit submissions therefore
reserve capacity against the latest state and cannot collectively exceed the
50-task per-conversation limit; shutdown is rechecked at the same boundary.
The task endpoint rejects non-object parameter values (including null and
arrays), unknown keys, non-string style/negative/size values, and non-boolean
`noText` values with HTTP 400 before creating a task. Valid booleans are not
coerced: `false` remains in saved metadata and adds no no-text instruction,
while `true` adds the instruction. Regression coverage in
`apps/image-studio/src/routes.test.ts` synchronizes 51 source checks and
asserts exactly 50 admissions, and separately checks malformed values plus both
boolean meanings.

`POST .../archive` validates explicit selected paths and issues a one-use,
60-second download ticket. `GET /g/archive/:ticket` rechecks gallery ownership
and streams a stored UTF-8 ZIP using per-file buffers and a central directory;
the panel does not assemble the archive. Closing the response destroys its
stream, and errors during streaming abort the response instead of writing a
successful ZIP footer.

`POST .../tags` preserves existing metadata while saving normalized unique
tags (up to 30, each at most 80 characters). Optional `tags` and `parameters`
fields remain compatible with old sidecars. `POST .../file` with `source`
records `operation: transform`, so canvas results use the existing version
graph rather than a separate revision system.

Publication settings persist an ordered list of paths/captions and a text
watermark (up to 120 characters and four corner positions). Public HTML escapes
captions, exposes only selected files, and public file requests enforce that
selection too. Sharp rasterizes a separate watermarked PNG for public delivery;
the original private bytes remain unchanged. ETags are computed from the
delivered bytes. `POST .../preview` creates an owner-checked five-minute capability
for draft settings, sharing the public HTML/image renderer without persisting a
publication or incrementing views. Republishing preserves daily view counters
and previous settings unless new settings are supplied.


Localized image operations live in `apps/image-studio/src/selection.ts`. Sharp
validates the source raster with a 64-megapixel ceiling, converts rectangle,
lasso, or monochrome mask selections into a bounded crop, and composites model
output through that mask. The final compositor copies every pixel outside the
selection from the decoded source. Extraction emits a transparent PNG; placement
resizes the extracted object when requested and alpha-composites it on a base
image. Foreground discovery and the magic wand analyze a copy capped at 1000 px
on its longest side, then map their result back to natural image coordinates.

The file sidecars form a version graph through `source`, `operation`,
`restoredFrom`, and optional selection bounds. Restore is non-destructive: the
historical bytes are copied into a new node whose parent is the currently viewed
node. Renaming a file rewrites references from descendants and restored nodes.
The same store methods back the UI routes and MCP tools, so assistant changes and
manual changes appear in one history.

`POST /mcp/image-studio` is a stateless Streamable HTTP MCP endpoint scoped by
the signed `k`, `user`, and `conv` query values. It verifies that the user owns
an `images` conversation before exposing `image_list`, `image_open`,
`image_find_objects`, `image_generate`, `image_edit`, `image_retouch`,
`image_extract`, `image_place`, `image_restore`, `image_rename`, and
`image_delete`. `image_open` returns actual image content to the model. Plan
mode appends `ro=1`: list, open, and object discovery stay available while every
mutating handler refuses the call. Model-backed generation and retouch share a
per-conversation active slot.

The core generator names the exact `/studio/...` paths of the source crop,
mask, and references in its prompt. These names match attachment `serverPath`
values, allowing the shared LLM-runner attachment preparer to replace them with
temporary readable files for both embedded and HTTP CLI execution.

## Make ↔ ядро: порты `MakeCore` и `MakeService` (2026-09-07)

GitHub operations are additive local compatibility RPCs in `coreRpc.ts`:
`githubCreateRepository`, `githubCredentialFor`, `githubPagesEnable/Status`,
`makeProjectDefaults`, and `githubGitRun`. LocalMakeCore delegates to the
injected GithubService; inputs and results are validated without echoing tokens
in validation errors. `makeRepositoryConversation` allocates an idempotent empty
Make conversation through db.chat; GitHub accepts that conversation ID directly,
without a synthetic Core project. See [GitHub access](data-auth.md#github-access) and
[the wire contract](protocol.md#github-access).

GithubService retains installation tokens in memory with a five-minute expiry
margin. REST 401 and git authentication failures evict the token and allow one
refresh; Pages and repository creation continue with the refreshed REST token.
Issuance retries network errors or 5xx once after 200 ms, never 4xx. Git output
redacts both credentials used by a retry. The process restart clears this cache;

`server.ts` falls back to `VC_GITHUB_TOKEN` for operator GitHub reads and pull
requests. If the fallback is empty, the original error reaches `operatorMcp.ts`.
For `github_token_unavailable`, it includes the GitHub status in `detail` and
an access hint in `hint`. `repo_changes` keeps failures local to each repository.
see [token scope and lifecycle](protocol.md#github).


`makeBridge/coreRpc.ts` explicitly dispatches `currentContext`,
`projectUsage` and `conversationAttachments` with local compatibility schemas
for the pinned contract. Invalid arguments return 400; a missing Core method
returns 409. Results are validated before returning, and
`makeBridge/coreRpc.test.ts` covers all three calls. The area review since
`92494505` includes this dispatch fix and the CoreTunnel error boundary above;
the `openStandWindow` argument type uses `z.infer<typeof standWindowArgs>`.

Make stand working copies resolve through `stand:<conversationId>/<hostProjectId>/<standId>`
(two UUIDs and a Kanban stand id such as `dev-5b9d0ce6-61b`). The Git workspace resolver requires the conversation owner and
its Make project to match the caller and route project. It reads Kanban details
through the same authorized `MakeProjectAdapters.getStand` client, matches the
conversation repository against `DEV_COMPONENT_REGISTRY`, and uses the matching
live entry's path and branch. Missing live entries return `409 stand_not_live`;
owner/project mismatches and Kanban 404 return `404 workspace_not_found`.
Machine permissions come from the conversation project, falling back to the
host project only when no machine access exists there. The resolved kind is
`project-worktree`, with the conversation id retained.
For these workspaces, `storybook/open` uses a stand proxy lease for the session
port when enabled, otherwise the existing machine bridge. Other workspace kinds
retain direct and tunnel access selection.

Make stand `status` on a Kanban 404 reports `creating` only while a `create` job
is still running; a succeeded create followed by 404 means the stand was deleted
and the status fails with `stand_not_found`. `detach` on a 404 returns an idle
state so the Make service drops the conversation binding; otherwise a stale
binding keeps the stand selector locked and rejects new `create` with 409.

`StorybookSessions` appends `--port <port> --no-open --ci` to the configured
command (default: `npm run storybook`). For `npm run`, `npm exec` and `npx`
invocations it inserts `--` before these flags unless the command already has
a standalone separator, including a trailing `--`. Other launch commands keep
their existing argument forwarding.

Errors of the components routes (`routes/projectComponents.ts` `handle`) keep
the `statusCode` and code of errors that carry them: stand proxy
`stand_not_found` 404, `stand_proxy_unavailable` 503, adapter
`invalid_stand_response` 502, and Storybook start refusals 409
`machine_offline` (machine not connected) and 409 `storybook_no_free_port`
(every port 6006–6046 used by sessions on that machine). The body is
`{error, code, message}`; errors without a status remain 409
`components_failed`. A `failed` Storybook session carries `errorCode`
(`ProjectStorybookErrorCode`): `storybook_exit_nonzero` (sentinel exit code
≠ 0), `storybook_exited_before_ready` (exit 0 or PTY exit before readiness),
`pty_error` (PTY error or session gone during probes),
`storybook_ready_timeout`, and `storybook_port_busy` when the log shows
`EADDRINUSE` or `port N is already in use/not available`, which overrides the
exit codes. A successful start clears `errorCode`.

### Project mode в Core (2026-10-07)

### Comparing conversation branches with dev

Stand Git accepts `compare {base, head, fetch?}`. For each component, compare
its conversation branch (or commit SHA) as `head` against `base: origin/dev`,
with `fetch: true` for current remote evidence. `ahead` counts commits exclusive
to head, `behind` counts commits exclusive to base, `mergeBase` is the common
ancestor SHA (null for unrelated histories), and `contained` is true exactly
when ahead is zero. Upstream status alone does not prove delivery to dev.

`GitWorkspaceService.compare` validates both refs, optionally fetches origin,
resolves both to commits and runs rev-list/merge-base under the existing
workspace lock and command policy. A failed fetch or unresolved ref fails the
operation; it never falls back to stale success. It requires read access and
does not checkout, merge, or edit the worktree. Component routing uses the same
conversation worktree and authorization as other stand Git reads.
Core's RPC adapter validates compare inputs/results locally for compatibility
with the pinned pre-compare Make contract; the owner contract exposes the same
operation to Make clients.


See [conversation stand worktrees](#make-conversation-stand-worktrees) for local
multi-repository bindings and component routing.



`LocalMakeCore` получает список доступных проектов из `db.projects`, сохраняя роль
текущего участника. Структуру и дизайн рабочей копии он читает только через
read-only `machineFs`: обход исключает каталоги сборки, VCS и кэши (`.nx`,
`.angular`, `.turbo`, `out-tsc`), ограничен 50 000 просмотренными записями и 2000
включёнными в результат файлами, 256 КиБ на прочитанный файл и 4 МиБ суммарно для
прочитанного содержимого. Структурный скан читает только
`package.json`, а stories и style files считает по именам, поэтому размер исходников
монорепозитория не расходует байтовый лимит. Отдельный дизайн-скан выбранного
подпроекта читает style/JSON/TypeScript-файлы и извлекает CSS custom properties из
`:root` и `data-theme`, простые token maps и экспортированные компоненты.

Make project-context tools call three additional Core ports: `currentContext`
returns the current conversation and linked-project settings with
`ciExecAuthRef` removed; `projectUsage` aggregates the owner's usage with a
project-id SQL filter; `conversationAttachments` returns deduplicated attachment
metadata and upload IDs from the authorized conversation history. Core currently
pins the vendor `make-contracts` 1.8.18 archive, so `makeBridge/coreRpc.ts`
validates and dispatches these method names locally until that archive is updated.
This compatibility branch is covered by the internal `/internal/make/core` route
table in `coreRpc.test.ts`; otherwise the older dispatcher would answer
`400 unknown method` even though `LocalMakeCore` implements the methods.

Git-операции project mode используют тот же `GitWorkspaceService`, что REST
`/api/projects/:id/git/*`. Поэтому членство, доступ к машине, право записи,
занятость workspace и запрет push в protected branches проверяются в одном месте.
Те же методы проходят через schema-validated `/internal/make/core` RPC.
Контракт Make 1.8.13 также проводит через этот сервис `branch {name, from?}`,
`checkout {name}` и `merge {from}`. Все три операции требуют чистого рабочего
дерева и существующей ветки; checkout создаёт локальную tracking-ветку из
`origin`, когда локальной ещё нет. Merge выполняется с `--no-edit`, а при
конфликте собирает имена конфликтующих файлов, делает `merge --abort` и
возвращает штатный результат `conflict`, не оставляя stand в незавершённом merge.

`makeBridge/projectAdapters.ts` accepts ready `managed`, `thin-client` and
`local-stand` base environments only when `machines[0]` matches the selected
machine. Draft, provisioning, failed and other-machine environments cannot
enable `options.canCreate` or create a stand. For a Core Make conversation
(`sislex/voiceAIChat`), a `local-stand` host follows the existing live workflow:
`attach` prepares `<reposRoot>/make-worktrees/<conversationId>` and posts
`{workingCopyPath}` to `components/core/live`. A matching live binding reports
`ready`; preview is obtained through the stand proxy at the gateway URL.
Files and git resolve that conversation checkout, with the existing membership,
repository, machine and path checks. The local launcher uses the same checkout
via `SISLEXA_STAND_CORE_SOURCE`; see [local stand setup](deploy.md#isolated-local-stand-without-docker-npm-run-dev-stand).

`server.ts` wires both project adapters in `makeBridge/projectAdapters.ts`.
Stand preview calls the Kanban HTTP API at `kanbanUrl` when Kanban mode is
remote. Start reuses a stand on the selected project machine or creates one
from an environment assigned to that machine. Status and URL resolve the stand's
gateway, then exchange it for an owner-checked inspector lease when `previewAccess`
is available. Make uses that lease for donor previews and browser actions. Donor file access is a
separate, explicit read-only Core port: list/read resolve the current member's project
machine, scope every relative path below the subproject saved in the conversation pair,
reject text files above 2 MiB and binary files, and expose no write method. The Make MCP
does not accept a donor project ID from the model and calls this port only for a saved
project reference with `access: files`; `preview` remains the default. `live_on` and `live_off` address a component of a specified stand;
live writes use that stand machine's configured project working-copy path,
never a caller-supplied absolute path. Project access and write roles are
checked before mutation; Kanban remains responsible for allocation, durable
operations, live-process readiness and machine/path validation. Transport
failure or an offline Kanban returns 503 `stand_preview_unavailable`; Kanban
client errors retain their HTTP status.

`MakeRequestAuthority` creates an in-memory, random capability for each outbound
request, bound to the user, exact method and URL, with a 30-second lifetime and
immediate revocation on completion. The ordinary Core authenticator recognizes the forwarded original request from
the remote service's authenticated `POST /internal/whoami` callback. Relative and
absolute URL representations are canonicalized to the same path plus query before
the exact comparison; method, query and path changes remain denied. No user session
or persistent credential is created. Design file
reads use the authenticated Make file API through Fastify injection, so the
same adapter works with embedded Make and the remote Make proxy.

Transfer requires repository write permission and a writable, clean project
machine workspace. The target project must point to the selected repository:
`sislex/sislexa-core-ui` or UI Kit's `sislex/sielexa-ui`. Core reads only the
selected files of an owned Make conversation, creates a backlog task and a
`task_designs` link, then creates a unique `make/<slug>-<suffix>` branch, writes
files, commits and pushes through `GitWorkspaceService`. After recording the
pushed CI workspace revision it moves the task to awaiting-merge and restores
the original branch. Failed writes remain on the transfer branch for recovery;
the task is not advertised as ready to merge before a successful push. A local
workspace guard prevents overlapping Make transfers. Transfers are bounded to
200 files, the Git editor per-file limit and 4 MiB total. The explicit internal
transfer option on `linkTaskDesign` permits an owned design from another
project; ordinary link requests retain the same-project rule.

Project-mode scans of the machine working copy (`LocalMakeCore`) count the
4 MiB budget only for files they read. `projectStructure` reads only
`package.json`; `projectDesign` reads style files, `package.json`,
tailwind/postcss configs and token/theme files, lists stories by name and reads
component sources (`*.tsx`, `*.jsx`, `*.component.ts`) last, smallest first,
with the remaining budget. A design over the budget is returned partially
instead of `413 project_byte_limit_exceeded`.

The Core RPC compatibility adapter dispatches the project-mode methods required by the pinned and current Make contracts,
preserves adapter HTTP errors, accepts `live_on`/`live_off` and retains transfer
branch/task/design URLs. The installed make-contracts 1.4 schemas only describe
start/status/url and the minimal transfer result; Make clients must adopt the
extended operations/results to expose them. Cross-project task design reads
through Make's scoped MCP additionally require Make-owner support (its current
scope validator requires the conversation's project to match the task).
For GitHub repository credentials, use the additive Core GitHub RPC described
above; it accepts owned Make conversation IDs. Stand provisioning and live
push/preview acceptance are separate from these injected Core transport tests.

### Make project-mode and data-storage: repository backend boundary

The Core part of Make git is implemented in `makeBridge/coreRpc.ts`,
`makeBridge/localCore.ts`, `github/service.ts` and `db/repos/github.ts`.
`makeRepositoryConversation` allocates an empty Make conversation, then its ID
can be used as `projectRef` for repository creation, Git and Pages. The old
Core-project-only restriction no longer applies. Repository persistence and
recovery limits are in [data-auth](data-auth.md#github-access); machine policy
is in [projects](projects.md#make-github-repository-bindings).

This checkout delegates `/api/make` to the Make owner via
`apps/server/src/makeBridge/proxy.ts`; it contains no owned `apps/make` or
`packages/make-contracts` implementation. The requested create/publish,
operation-status, push/git-status and Pages REST handlers, workshop export and
read-only transition, template dev command and `make_publish_site` must be
verified in `sislex/make` (owner KB: `make:project-mode.md` and
`make:data-storage.md`, see [module resolution](modules.md)). The Core change
alone does not establish those behaviors or end-to-end operation resumption.
Core Pages enables workflow-based publishing and returns upstream status/URL;
it does not generate or run the site's workflow. A status lookup of a repository
without Pages returns `disabled`; enabling Pages for a private Sislexa-mode
repository fails with `pages_requires_public` (`github/service.ts`).

For the Make project-mode/data-storage lookup, distinguish the two implemented
Core replay points (conversation allocation and an already saved repository)
from the owner operation journal. Neither Core replay point resumes file export,
clone/init, commit or push. The requested REST paths `/api/make/projects`,
`/api/make/projects/:id/publish`, `/api/make/operations/:operationId`,
`/api/make/projects/:id/push`, `/api/make/projects/:id/git-status` and
`/api/make/projects/:id/pages` belong to the Make owner behind the proxy.
Their implementation, `make_publish_site`, workshop read-only behavior and the
HTML template's Node server cannot be established from this Core diff. Resolve
`make:project-mode.md` and `make:data-storage.md` in the owner module before
claiming the complete create/publish/push/Pages workflow is available.

Серверная часть Make уже выделена в workspace `apps/make` (`@voicechat/make`) и умеет
запускаться отдельно (`src/standalone/index.ts`). В compose это сервис `make:8788`, а ядро
использует `VC_MAKE_MODE=remote`; для dev/desktop сохраняется `embedded`. Границу пакетов
проверяют `apps/make/src/boundary.test.ts` и `apps/server/src/makeBridge/boundary.test.ts`.
UI Make остаётся в `packages/ui` и собирается общим web-клиентом; авторизация, разговоры,
членство и пользовательские WS-соединения принадлежат ядру.

- **`apps/make/src/core.ts` — `MakeCore`, «что Make нужно от ядра»**: разговор и его владелец, проект
  Make-разговора и членство (`isProjectViewer`), Make-разговоры владельца (квота), связи
  «дизайн ↔ карточка» (`taskLinks`, `linkTaskDesign`, `unlinkTaskDesign`, `linkableTasks`,
  `taskDesigns`), `project`, `userExists`, `boardChanged`, файловый мост машины только на чтение
  (`machineFs`). Реализации — `apps/server/src/makeBridge/localCore.ts` над DB/машинами/канбаном
  и `apps/make/src/standalone/httpCore.ts` через HTTP к ядру. `apps/make/src/routes.ts` и
  `apps/make/src/mcp.ts` принимают `core`, а не `db`,
  и **не импортируют** `db/`, `users/`, `agents/`, `turns` — гейт это проверяет по тексту импортов.
- **`apps/make/src/service.ts` — `MakeService`, «что ядру нужно от Make»**: `promptContext` (блок промпта
  Make-чата), `turnSnapshot` (id снимка «До правок» для `meta.makeSnapshotId`), `listFiles`
  (проверка путей `makeSources` цикла доработки в `routes/projects.ts`), `taskSources`
  (Make-источники рана CI и подготовки задачи), `adminStats`/`metrics` (админка), `sweep`,
  `subscribe` (кадры `make.changed`/`make.presence` для WS-сессии). `turns.ts`,
  `ci/modelHooks.ts`, `routes/projects.ts`, `routes/admin.ts` получают `make?: Pick<MakeService, …>`
  и ничего больше о Make не знают. Вне композиции процессов и адаптеров `makeBridge/`
  ядро импортирует из `@voicechat/make` только типы; исключения перечислены в гейте границы.
- **`apps/make/src/module.ts` — `createMakeModule({ dataDir, core, mcpSecret, mcpBaseUrl })`** собирает
  мастерские, шину, библиотеку, роуты и MCP и отдаёт `service`; его создаёт ядро в embedded
  или `buildMakeServer` в отдельном сервисе.
- **Scope-токены рана (`apps/make/src/taskScope.ts`)** — HMAC-SHA256 над JSON `{ userId, projectId, taskId,
  sources, expiresAt }` секретом MCP (`?k=`), TTL 30 мин, вместо прежнего `MakeTaskScopeBroker` в
  памяти процесса: токен выдаёт ядро (`MakeService.taskSources`), проверяет MCP Make
  (`verifyTaskScope`); в remote это разные процессы. Содержимое — заявка: MCP сверяет его с
  актуальными `taskDesigns`, проектом разговора и членством (`authorizeTaskSource`).
- **Make — отдельный пакет `apps/make` (`@voicechat/make`), круг 2 (2026-09-07).** Код мастерских,
  роутов и MCP физически живёт там; ядро импортирует только типы портов и `createMakeModule`
  (гейт `makeBridge/boundary.test.ts`), пакет Make не импортирует ядро, `better-sqlite3` и
  исполнителей (гейт `apps/make/src/boundary.test.ts`). Два режима у ядра (`config.makeMode`):
  `embedded` (по умолчанию — dev, desktop, тесты: `createMakeModule` в процессе ядра) и `remote`
  (`VC_MAKE_MODE=remote`, `VC_MAKE_URL`, `VC_INTERNAL_TOKEN`, `VC_MCP_SECRET`): Make — отдельный
  процесс `apps/make/src/standalone` (`buildMakeServer`), ядро получает `MakeService` из
  `makeBridge/remote.ts` — RPC к `/internal/service` Make за `promptContext`/`listFiles`/`adminStats`/
  `metrics`/`sweep`, `taskSources` считает само (нужны секрет и `makeMcpBaseUrl`), `turnSnapshot` и
  `subscribe` — локальная `MakeHub`, которую наполняют события от Make. Внутренний API ядра
  (`routes/internal.ts`, регистрируется только при `VC_INTERNAL_TOKEN`, не под `/api/`):
  `POST /internal/make/core` — RPC порта `MakeCore` над `LocalMakeCore` (белый список методов —
  `CORE_RPC_METHODS` в `apps/make/src/internal.ts`), `POST /internal/make/events` — события шины
  Make (`changed`/`presence`/`turnSnapshot` → `hub.apply`), `POST /internal/whoami` —
  аутентификация пересланного запроса тем же кодом, что preHandler `/api/*` (`authenticate` из
  `registerAuth`: Bearer → cookie → preview-cookie, CSRF для мутаций по cookie,
  `password_change_required`). Процесс Make авторизации не имеет: `standalone/auth.ts` пересылает
  `cookie`/`authorization`/`x-vc-csrf` вместе с методом и путём в `whoami`, чтения кэширует 30 с по
  токену и классу пути (`/api/preview/` отдельно), мутации — каждый раз; ядро недоступно → 503
  `core_unavailable`. MCP `/mcp/make` в `remote` слушает Make, поэтому исполнителю отдаётся
  `VC_MAKE_MCP_PUBLIC_BASE` (без него — `VC_MAKE_URL`), а секрет `?k=` общий. Контракт `MakeCore`
  (local vs http) и интеграция «ядро + Make на двух портах» — `makeBridge/core.contract.test.ts`,
  `makeBridge/remote.integration.test.ts`.
- **Попутно найдено:** квота Make на пользователя считалась по пустому списку — `listConversations`
  без `scope` отдаёт только `chat`, а Make-разговоры живут в scope `make`; `LocalMakeCore.
  makeConversationIdsOf` теперь запрашивает `scope: 'make'`.
- Общие утилиты, исторически лежавшие в `make/`, переехали: `SlidingWindowLimiter` и `parseStoryFile`
  — в `@voicechat/shared` (чистые; вход, приглашения, студия картинок, компоненты репозитория),
  SSRF-гард `assertPublicHost`/`isPublicAddress` — `util/publicHost.ts` ядра (`routes/previewProxy.ts`
  оборачивает его в `PreviewProxyError(403)`) и намеренная копия `apps/make/src/publicHost.ts`.

## Bounded cold-start conversation history

Core uses shared `buildConversationPromptWithin` for cold starts: no session,
edited/deleted history, provider switch, and retry after a lost Codex thread.
Turn execution and the context inspector share `prompt/coldStart.ts`.
`VC_COLD_START_PROMPT_CHARS` sets the rendered history budget (default 200,000
characters, approximately 50k tokens). Invalid, nonpositive or noninteger values
use the default. The newest contiguous messages fit including role labels and
separators. An oversized newest message retains its ending. Short histories keep
the existing prompt format; resumed turns still send only the new message.

An omission notice precedes retained history. The optional shared-helper summary
block follows that notice and precedes recent messages. Notice, summary,
attachment instructions and other turn context are additional to the history
budget. B01 does not generate or persist summaries. Inspector history details
expose the same bounded prompt and its size; stored messages remain unchanged.

`conversationSummary.ts` supplies the rolling summary consumed by that cold
start. After 40 published messages beyond the stored boundary it starts a
deduplicated background run with the cheapest configured runner model. Each call
has a fresh session, plan permission, disabled execution and no tools. It folds
messages oldest first in 20,000-character batches, truncating each message text
to 2,000 characters. Prior and generated summaries are capped at 8,000 characters;
the prompt asks for at most 900 words, which fit. The full prompt is capped
at 32,000 characters. Each failed or empty response retries once through the
other configured runner (Codex Luna primary, Claude Haiku secondary when both
exist). Each attempt times out after 120 seconds in the background or 60 seconds when the user waits for it
(thread reset), and cancels its runner handle. The boundary moves after every finished batch, so a later
failure keeps that work. Successful completion emits
`chat.conversation`. Per-attempt failures emit structured JSON directly to stdout:
`conversation_summary_failed`, conversation id, model, error class/message,
batch message count and prompt characters, without attaching history or prompts.
Fastify is created with `logger: false`; the previous `app.log.warn` wiring therefore
dropped these errors entirely. Direct stdout logging keeps them on the same container
log channel as `api_request_problem`. Failed background runs keep the prior
summary and move the next automatic attempt to the following 40-message boundary.
The summary REST refresh bypasses the threshold. Thread reset adds a persisted,
bounded deterministic fallback if refresh leaves uncovered messages; see
[Session cost and summary reset](llm.md#session-cost-and-summary-reset).

The emergency summary keeps the known facts without nesting its own headers. Before 2026-12-28 an attempt had
30 s while a full batch takes 30–40 s: both runners timed out on long conversations and facts were lost.

## Account profile query path

`GET /api/me/profile` runs its independent reads concurrently. Conversation
count uses `ChatRepo.conversationCount(userId)` and session activity uses
`IdentityRepo.sessionActivityForUser(userId)`, so opening one account does not
build global maps for every user. The response includes machine counts only;
the existing `/api/agents` route remains the source for versions and telemetry
when the Machines tab opens.

## Slow and failed API diagnostics

Core logs an `api_request_problem` JSON event for completed `/api` and `/internal`
requests returning 5xx or taking at least two seconds. Events contain method,
registered route template, status and duration only; query strings, actual path
parameters, headers, credentials and bodies are excluded. Inspect container logs
when an intermittent dependency timeout cannot be reproduced; health endpoints
alone do not prove admin user-list or signup callback availability.

For slow page startup, measure the complete browser request set. The Users page
requests `/api/admin/users/usage-summary` for the current month alongside its user
list and shell initialization. Individual user-list probes missed its database
queue delay; the response timing logs and a PostgreSQL activity sample identified
the expensive summary. Public Core/Identity health continued responding quickly
during that queue, so this was not an event-loop or general network stall.

## Persistent environment links

Core owns environment service links in `apps/server/src/agents/linkManager.ts`.
The `environments` repository owns `environment_links`: a composite environment
foreign key cascades deletion, a service tuple is idempotent, and listener ports
are unique per client machine. Startup schema installation adds the table to
existing SQLite databases and the generated PostgreSQL schema under its migration
lock. Link identity and listener port survive restarts; runtime state is
`open` or `down`.

Tunnel frames of one tunnel are handled strictly in arrival order (`TunnelSession.queue`):
authorization is asynchronous and cached for data frames, and without the queue an HTTP request
sent right after `tunnel.open` overtook `tunnel.connect`, so the target agent dropped it and the
transfer hung (environments-v3 U03: the production snapshot download timed out).

Core also applies relay backpressure. Agents pause their TCP reads only while their own WebSocket
send is pending, so a producer on a fast link (the production snapshot server next to Core) outran
a consumer on a slow link and Core queued the whole stream: the production Core ran out of its
524 MB heap during the U03 snapshot transfer. After relaying `tunnel.data`, Core checks the
consumer socket `bufferedAmount`; at 8 MiB it sends `tunnel.pause` to the producer for that
connection and polls every 25 ms, sending `tunnel.resume` once the backlog is at most 2 MiB.
Agent-initiated `tunnel.pause`/`tunnel.resume` are still relayed, but a relayed resume is held
while Core's own pause is active, and Core does not resume a producer the consuming agent paused.

The machines module starts and stops LinkManager in both embedded and standalone
modes. Startup and machine connection changes reconcile persisted links; either
endpoint reconnecting reopens its tunnel. The listener uses
`host: 'docker-host'` and the saved port, without an idle TTL. Both connected
agents must report version 0.21.0 or newer; incompatible versions produce
`Agent 0.21.0 or newer is required`. Installing agents and commissioning Docker
network connectivity remain operator work.

Links persist `transport` (`vpn` or `tunnel`) and `address`. Both SQLite
column migrations and the generated PostgreSQL upgrade plan backfill existing
links as `tunnel`, `host.docker.internal:<listenerPort>`. VPN selection uses
the project's creator as network owner, requires both machines to belong to that
owner, fresh telemetry matching the owner's tailnet and verified device bindings,
and an applied environment grant covering both machines and the service port.
The returned VPN address is the server's bound VPN IPv4 plus the published
`servicePort`; no tunnel is opened. IPv6-only, stale, missing or mismatched
observations and unavailable grants fall back to the stage-3 tunnel.

Agent connection/telemetry changes and persisted VPN service changes trigger
reconciliation in embedded and standalone modes. Reconciliation switches both
ways, closes obsolete tunnels, and keeps delayed tunnel-close callbacks from
marking a VPN link down. Removed environments fail authorization for either
transport. Applying/removing Tailscale grants belongs to VpnService; joining nodes,
publishing the service on its VPN address and commissioning real connectivity
remain operator work.

Each tunnel frame is authorized locally against the persisted link and its
environment state (`provisioning` or `ready`). Missing, removed, or inactive
environments fail closed. Deleting a link closes both endpoints. The machines
RPC and HttpMachines expose `ensureLink(input)`,
`deleteLink(projectId, environmentId, id)`, and
`listLinks(projectId, environmentId)`; the Kanban Core dispatcher exposes the
same methods with the `machines.` prefix. These are trusted internal worker
ports, not user-facing APIs; no Kanban authorization callback or connected
RPC event client is required to keep a link alive.

## Make conversation stand worktrees

Local stands accept `makeStand {op:'component', action:'attach'|'detach', component}`
for core, core-ui and make. Optional `component` on files/git selects the attached
repository; omission selects the conversation's primary repository. The primary
binding remains the top-level stand result even after an operation against a
secondary checkout, while `components` reports every matching live checkout with
its component, branch, path and phase. Files/Git fail with
`component_not_in_stand` when the selected component has no conversation-owned
live entry. Core validates this extension locally in
`makeBridge/coreRpc.ts` and `makeBridge/projectAdapters.ts`, so the pinned
make-contracts archive does not need to publish the extension first.

Secondary worktrees use `<reposRoot>/make-worktrees/<conversationId>-<component>`;
the primary retains its existing path. Local preparation in
`makeBridge/standWorkspace.ts` seeds repository clones from the host environment's
`SISLEXA_STAND_SHARE/<repository>` (or explicit `SISLEXA_STAND_SOURCES`).
Core passes this root in the agent payload; the agent can also use those environment
variables, but never derives the seed from its HOME. A missing/non-absolute root
or missing seed fails before cloning. Preparation rewrites origin to the registry URL, restricts fetch
to `dev` and `make/*`, and defaults new branches to
`make/conversation-<id8>`. Non-local stands reject secondary components. Attaching
passes the selected live path to Kanban; detaching one secondary component removes
only that component's live binding and leaves the other attached repositories
addressable.

The local launcher in `scripts/dev-stand-local.mjs` accepts prepared Core, Core UI
and Make checkouts through `SISLEXA_STAND_CORE_SOURCE`,
`SISLEXA_STAND_CORE_UI_SOURCE` and `SISLEXA_STAND_MAKE_SOURCE`. Each override must
already contain `.git` and `node_modules`; the launcher skips its own worktree and
install for that repository. Core keeps `tsx` development execution, Core UI keeps
Vite HMR, and an external Make checkout runs both its watched API and frontend
build/server so visible Make UI changes come from the conversation checkout.

`MakeProjectAdapters.makeStand` implements the make-contracts 1.7.0 port in
embedded and remote Make. Core checks the conversation owner and resolves its
project through `db.chat.makeConversationProject`; project viewers cannot use
this editing port. The standard Make RPC dispatcher validates both operations
and results. `server.ts` supplies the machines, Git runtime and optional stand
proxy lease service directly.

Options match the project's GitHub repository against `DEV_COMPONENT_REGISTRY`.
They include the conversation project's stands and other accessible projects'
stands containing that component, with machine names and live branch/head.
For online, authorized host machines, each option also includes
`conversationWorktree?: { branch }` when the read-only agent `inspect` action
finds a registered `<reposRoot>/make-worktrees/<conversationId>` via
`git worktree list --porcelain`. Inspection does not fetch, clone or create a
worktree; missing, detached or unavailable worktrees omit the field. Core's
RPC compatibility adapter preserves and validates this extension with older
Make contracts. The Make consumer must support the field to display it.
Details are requested in parallel and only for stands on online machines:
Kanban holds a details request for an offline machine for about 30 seconds,
longer than Make's 15-second Core timeout. Offline stands come from the stand
list with status `stopped`; Files and Git skip them. A status poll also reads
the stand's `/operations`: a running Kanban `live-start` job is reported as
`installing` and `live-stop`/`override` as `switching`, since Kanban's details
show the live entry only after the job finishes. Kanban detail statuses
`ready`/`degraded` map to `running` and `recovering` to `starting`. Creation selects a host with a `managed` or `thin-client` environment in the
`ready` state whose first machine is the requested agent. The shared
`readyStandEnvironment` filter in `apps/server/src/makeBridge/projectAdapters.ts`
is used by Make options/create and `standPreview`; draft/failed thin-client
bases and bases assigned to another primary machine are rejected. Core never
provisions a base environment implicitly.

Thin-client attachment reuses the ordinary conversation-worktree path: Kanban
receives that worktree for component live mode, and subsequent Files/Git operations
stay scoped to it.
During creation, Kanban can return 404 for stand details before publishing its
manifest. Status then queries the same authorized host/stand `/operations`
endpoint and reports `creating`, retaining `standId` and `hostProjectId`, when
a create operation exists and has not failed. A running create takes precedence
over an older failed attempt; a succeeded create still waits for the manifest.
A failed create reports its mapped error, and no create operation reports
`stand_not_found`. This fallback applies only to status and detail HTTP 404;
authorization and other transport errors retain their normal handling.

Attach works inside the stand host project's machine `reposRoot`, because
Kanban admits a live working copy and its Git common directory only under that
machine's `path` or `reposRoot`. The component repository is cloned once into
`<reposRoot>/<repository name>` (origin must match the registry repository),
fetched, and the conversation worktree is `<reposRoot>/make-worktrees/<conversationId>`.
The fixed agent-side Node program launches Git with argv and `shell: false`;
user values travel as base64 JSON. A registered conversation worktree can be
reused only on its existing branch. Local preparation with no explicit branch or
new-branch request reuses the default conversation branch when it exists locally
or on origin (local takes precedence); only an absent branch is created from `dev`.
For a component attachment, Core sends the same conversation default
`make/conversation-<conversationId[:8]>` while keeping a component-specific
worktree path, so an earlier stand's branch history is retained instead of being
recreated. Explicit new-branch requests and non-local defaults still fail with
`branch_exists` when taken. If the selected branch is checked out in another registered worktree,
attachment fails with `branch_checked_out: <absolute path>`; Core preserves this
message for the caller and does not start component live mode. It does not move
or force-checkout that other working copy. New branches start from the requested remote base, otherwise
the project's `ciBaseBranch`. Kanban receives the resulting `workingCopyPath`
for component live mode. Status reads Kanban details; detach disables live
without deleting the worktree or branch and refuses to disable another
conversation's live copy.

Files and Git find the conversation's live copy through Kanban, rejecting
ambiguous bindings. File paths are relative to the computed worktree, checked
on the agent against real paths and the repository's registered worktrees.
Traversal, symlinks, `.git` metadata and directory mutations are refused;
individual files are limited to 2 MiB, including truncated agent reads.
File operations use the agent filesystem port. Git operations share the
`projectGit` implementation through a scoped `GitWorkspaceService` view that
rechecks machine permissions and retains command policy, locking and auditing.

`standPreview` returns the first HTTP(S) address from the stand's `gateway.urls`.
Make keeps all gateway addresses in `directUrls`; its separate `previewUrl` comes
from the stand proxy lease service when configured and is null when disabled.
Kanban and agent
failures become the contract's failed state/error codes; authorization failures
remain HTTP/RPC denials. Deployment and opening proxy ports are subsequent
operator commissioning, not part of worktree attachment.

## Project preview stands

An ordinary web project (for example an Angular app without a Sislexa component)
can show a Make stand through an owner-configured dev command. Config lives in the
Core-only table `project_stand_previews` (no Kanban or snapshot change):
`GET /api/projects/:id/stand-preview` (member) and `PUT` with
`{ command, port, workdir?, readinessPath? }` or `null` (project owner only;
`parseProjectStandPreview` in `packages/shared`, port 1024..65535 outside
`VC_STAND_PROXY_PORTS`, `workdir` relative without `..`/`.git`).

`makeBridge/projectPreview.ts` (`ProjectPreviews`) runs a fixed `node -e` program
through the agent exec bridge: realpath containment of `root/workdir` (root =
`projectWorkdir` directory or machine path), state/log in
`~/.sislexa/agent/data/project-previews/<projectId>.{json,log}` (0700/0600), detached
`shell: true` spawn with `PORT`, adoption of a foreign listener on the port (never
killed), status = own pid alive + HTTP probe (1 s), stop kills only its own
process group. The command passes Core's command gate and the machine policy
before start. The detached Node supervisor installs npm dependencies before the
dev command when package.json exists and node_modules or its successful fingerprint
is missing, or package.json/npm lockfile contents changed. It uses npm ci with
npm-shrinkwrap.json/package-lock.json, otherwise npm install. The previously empty
failure log was caused by inherited `npm_config_loglevel=silent`, not by a race
between process exit and log reading. Both invocations explicitly set
`--loglevel=error` before the subcommand, so environment or npmrc settings cannot
suppress npm error diagnostics.
The command gate and machine policy check these same command strings. stdout and
stderr go directly to the private log file. The regression test sets inherited
logging to silent and checks npm diagnostics for both a failing lifecycle script
and an invalid lockfile. A delayed lifecycle failure makes `phase=installing`
observable; an invalid lockfile can fail before the first status poll, so that
case checks the terminal status, exit code and npm log instead.
The fingerprint is written inside
node_modules only after success. The private progress file records installation
and dev-command exit codes. User stand replies add optional phase=installing,
exitCode and logs (last 8 KiB / 30 lines) to the existing status contract.
Status probes HTTP even without saved state; foreign listeners are never killed.
When the preview directory is absent, the machine program moves the legacy
`~/.voicechat/project-previews` directory there once. If `~/.voicechat` links to
`~/.sislexa/agent/data`, the files are already in place and the link is unnecessary.
The supervisor tests cover install caching, changed locks, install/start failures,
and external adoption. MAKE_TEMPLATE_START_TESTS=1 additionally clones and starts
both published Make npm templates on ephemeral ports, checking HTTP 200. Stand id is
`pp-<agentId>`; the StandProxy `stand` resolver routes `pp-` ids to
`ProjectPreviews.target` (port from config) and everything else to Kanban.
`MakeProjectAdapters.standPreview` and `makeStand` (when the project has no
component and has a config) bypass Kanban dev-stands: options/create/status/attach
start or probe the command and return the inspector lease URL; files/git act on
the machine root; detach only unbinds. Without a config, options report
`preview_command_missing`; `preview_*` error codes pass through to Make.

Local URL stands (`us-<machine>-<port>`) may carry the stand URL host (`preview.host`, only `localhost`/`127.0.0.1` with the same port). The proxy then sends that Host and Origin to the lease root instead of `127.0.0.1:<port>`, and rewrites absolute redirects to that host into the lease origin. Servers that route by Host (Caddy virtual hosts, Vite `allowedHosts`) otherwise serve another site: the minimal sislexa.by build answered with its storage UI on `127.0.0.1`, which redirected to `localhost` outside the lease, and login in the frame failed.

### User stands (Make stands library)

Make conversations without a project use user-scoped stands (name, URL, optional
folder/command/machine stored by Make). This path is the Core make-bridge: the
Make RPC reaches `createMakeCoreDispatcher`, then `LocalMakeCore.userStand`, and
finally `UserStands` in `makeBridge/userStand.ts`; `server.ts` injects the shared
command gate, machine registry, workspace-lock storage and `GithubService`.
`coreRpc.ts` validates `userStand` with a local zod schema while Core still pins
make-contracts 1.8.15 (the method is from make-contracts 1.8.16), and the
shared-service authority table grants it per user (`u0`). Operations: `machines` (own machines plus machines shared with any project
where the user is an active member, `db.machines.listUserMachineAccess`),
`start|status|stop` (same fixed program via `ProjectPreviews.runAt` with root =
the absolute stand folder, state id `sha256(user, machine, folder, port)`, command
gate with `projectId: null` and machine policy), `preview` (inspector lease; local stands may include up to 20 validated same-machine proxy routes `{path, port, targetHost, origin, stripPrefix}`) and
`files` list/read/write (folder-relative paths, containment through the program's
`check` action, 2 MiB limit, read returns `utf8` or `base64`; write passes
`createParents`, so `check` creates missing parent folders after containment
checks because agent `fs.write` does not create them). Start/stop/write need
owner or `full` share access; `read` shares allow status, preview, list and read.
Errors are `Error(code)` with an HTTP `statusCode`: `machine_unavailable`,
`machine_forbidden`, `path_outside_stand`, `stand_command_forbidden`,
`stand_proxy_unavailable`, `file_too_large`, `invalid_user_stand`, `stand_url_forbidden`,
`not_a_repository`.

`{ op: 'git', machineId, folder, operation }` runs Git for the Make `stand_git`
tool (make-contracts `userStandGitOperationSchema`): `status`, `branches`,
`checkout {name}`, `create_branch {name, from?}`, `commit {message, files?}` (no
files = `add -A`), `diff {path?}`. The folder is resolved to its realpath by the
program's `check` action and must be the repository root (`rev-parse
--show-toplevel` identifies the same directory via Bash `-ef`, else exit 64 →
`not_a_repository`), so `add -A` and checkout never reach outside the stand.
Directory identity permits Git for Windows forward slashes and Node backslashes
without allowing a repository subfolder. The fixed preview/check program is
transferred as gzip + base64 and decoded by a short Node bootstrap. This keeps
the program compact and avoids passing its nested supervisor quoting directly
through Windows/Git Bash; the previous command failed with an unmatched quote
and was reported as `machine_unavailable` even while the machine was online. Paths reuse the folder-relative schema
(no `..`, no `.git`), branch names `isValidGitBranchName`; scripts come from
`userStandGitScript` (status/branches/diff) and `git/scripts.ts`
(checkout/create_branch/commit), user data only in `VC_GIT_*` variables. Every
script goes through the command gate (`projectId: null`) and the per-folder
`acquireGitWorkspaceLock` shared with project Git; mutations need owner or `full`
access and the user's `repository:write` permission. A failing local git command answers `{ git: { op, ok: false, output } }`
(last 20 lines), success carries `branch`, `files`, `branches`, `commit` or `diff`
(capped at 200 000 characters, `truncated`).

Shared defines `UserStandGitRequest`, `UserStandGitOperation` and `UserStandGitResult`
in `gitWorkspace.ts`. Remote operations use machine Git credentials and return
fixed failure codes in `output` without transport or npm logs. They reject
detached HEAD, main and dev.

- The `check` operation (not Git) runs `makeBridge/standCheck.cjs` on the stand machine: types of the packages with
  changed files and the tests that import them. The program travels gzipped in a variable, answers in base64 between
  `==VC:check==` marks, needs write access to the machine and passes the command gate. Limit 150 s, exec 170 s.
- `grep {query, path?, glob?}` searches a fixed string in tracked and new files (ignored files
  are skipped) and returns `matches` (path, line, text), at most 200 lines or 120 KB; more sets
  `truncated`. A read share is enough. Make exposes it as `stand_files` action `search`.
- `sync_dev` requires a clean tree, fetches origin/dev and merges without editing
  the message. A conflict returns `conflict` with `files` after aborting the merge.
- `push {name?}` publishes HEAD to the same branch in origin. Outside `stand/*`
  supply the exact current branch as `name`.
- `merge_dev {name?, projectRef?}` fetches dev and runs the tracked AGENTS.md
  gate (`npm run gate:task -- --base origin/dev` or `gate:quick`). Unknown
  instructions fail closed. The response includes `gate` with command and exit
  status. After a successful gate it pushes the checked commit. GithubService
  uses the user's own token or the authorized repository binding for `projectRef`.
  App bindings request a token restricted to that repository with contents and
  pull request write access plus read access to checks, statuses and metadata.
  It creates or reuses a PR into dev, checks both check runs and commit statuses,
  and merges with a SHA precondition. Results include `prNumber` once available
  and `mergeSha` on success. Pending checks time out and leave the PR open.

`{ op: 'release', machineId, port }` / `{ op: 'release', url }` closes the
caller's StandProxy leases of that `us-`/`ue-` id at once (`StandProxy.release`)
instead of after the one-hour idle timeout; Make sends it when a stand is deleted,
moves to another address or leaves its preview frames. Leases of other users stay.
StandProxy stand id `us-<machineId>-<port>` is resolved by the `userStand` dep
(no project membership; port override rejected) and machine usability is
re-checked on every proxied request. `UserStands` keeps the active route set per user and `us-` stand id; `release` clears it. Each route can target only another validated, non-reserved port of that same machine.

External stands: `{ op: 'preview', url }` (http/https, no machine) opens an
inspector lease with id `ue-<sha256(origin)[:32]>`; `UserStands` keeps the
id -> origin map in memory (bounded to 1000, lost on restart: Make asks again).
The result is `{ url: <lease origin> + stand path/query, interactive: true }`, so
apps with absolute paths (`/webapp/main.js`) work at the root of the lease origin.
`standExternal.ts` is the SSRF guard: credentials and non-http(s) schemes are
refused, every DNS answer must be public (loopback, 10/8, 172.16/12, 192.168/16,
100.64/10, 169.254/16, 0/8, multicast, `::`, `::1`, fe80::/10, fc00::/7, NAT64 and
`metadata`/`localhost` names are refused) and the first address is pinned for
the connection via a fixed `lookup` (no DNS rebinding). The guard runs again on
every proxied request; `VC_STAND_PROXY_ALLOW_PRIVATE=1` (never set by default,
read from the process env) allows private targets for tests and local runs.
External leases have no public-artifact bypass. Request headers drop Core
cookies, Authorization, `x-vc-*`/`x-forwarded-*`; Host is the upstream host and
Origin/Referer of the lease origin are rewritten to the upstream origin. Response
headers: absolute `Location` on the upstream origin moves to the lease origin;
`Set-Cookie` loses Domain, SameSite (forced to `Lax`) and Secure on an http
lease, then gets the `sxs_<key>_` prefix; `X-Frame-Options`, CSP
`frame-ancestors`, HSTS and Alt-Svc are removed and `frame-ancestors 'self'
<Core origin> <lease origin>` is added. HTTPS upstreams use SNI and certificate
verification of the upstream hostname; WebSocket upgrades use the same path.
Apps embed their own absolute origin (an Angular `assets/config.json` with
`https://<stand>/meridian/api`), which would send API calls cross-origin and fail
CORS, so `standRewrite.ts` rewrites the upstream origin to the lease origin in
textual bodies of external leases only: `text/*`, `application/json`,
`*/*+json`, JavaScript, XHTML. Absolute, protocol-relative (`//host`),
JSON-escaped (`https:\/\/host`) and `ws`/`wss` forms are matched for the exact
host (a default port also matches its explicit `:443`/`:80`; other ports and
longer hostnames are left alone). Accept-Encoding sent upstream keeps only
gzip/deflate/br/identity; encoded bodies are decoded, sent as identity with an
exact Content-Length, and a strong ETag becomes weak. Bodies over 10 MiB, ranges
and binary types stream untouched. `Access-Control-Allow-Origin` equal to the
upstream origin and CSP sources naming it are rewritten too. Machine-tunnel
leases are unchanged.

Stand Git also reads history: `log` returns the latest 30 commits as text in `output` (`path` and a string in
the message narrow it), `diff` with `commit` shows that commit. Both are read-only like `status`.

Stand research: `{ op: 'research', conversationId, stand, url, navigate?, reload?, action }`
(`makeBridge/standResearch.ts`, `StandResearch`) runs one read-only browser-runner
`research` command (`tree`, `styles`, `screenshot`, `network`, `resource`; wire
shape in Playwright Reader `browser-contracts/browserResearch`) and returns
`{ research: <runner result> }`. The session is headless and ephemeral, id
`make-research-<sha256(user, conversation)>`, one tab per `stand` key, kept in
Core memory with the runner incarnation; a stale incarnation or closed tab is
reopened once. The tab opens the stand `url` when it is new or with `reload`;
`navigate` opens another page of the stand now; otherwise the current page
(after the assistant's own clicks) is kept. Every navigation URL and
resource URL (relative ones resolve against the tab page) passes
`resolveExternalStand`; loopback is allowed only with
`VC_STAND_RESEARCH_ALLOW_LOOPBACK=1` (Core and runner on the user's machine; the
runner then also needs `VC_BROWSER_ALLOW_LOOPBACK=1`). Calls of one session are
serialized. Without a runner the op answers `stand_proxy_unavailable`. The Make
core RPC route accepts 4 MiB bodies so 2 MiB stand files fit base64.

## Stand delivery to dev

Core owns the concrete routes registered by `routes/standDeliveries.ts`:
`POST /api/projects/:id/dev-stands/:standId/deliveries` accepts only
`{branch, title, component?}` and returns the coordinator's `{runId, taskId}`;
`component` selects core, core-ui or make. List, sync and sync status accept the
same optional query parameter.
`GET` on the same route returns up to 20 `StandDelivery` entries, newest first;
`POST .../sync-dev` returns `StandSyncResult`.
`GET .../sync-dev/status` returns `StandSyncStatus` (`{ behind }`) after
`git fetch origin dev` and `git rev-list --count HEAD..origin/dev`, without
merging or modifying the working tree. It permits read access, including dirty
trees, checks the same machine/repository/path boundaries, and shares the
per-machine/root busy lock with sync and delivery submission. Fetch failures
retain `stand_fetch_failed`. Git push sets the branch upstream to
`origin/<branch>` on success, replacing an inherited `origin/dev` upstream so
Repository ahead/behind counters compare against the pushed branch. Both contracts and URL builders
are exported from Shared. These exact routes take precedence over the Kanban proxy.

`makeBridge/standDeliveries.ts` checks project access, repository write permission
for mutations, the stand's machine and the Git workspace write policy. The working
copy comes only from the authorized Kanban manifest's live entries. The optional
body `component` on submission and query `component` on history/sync select exactly
that live entry. Without it Core prefers the entry whose repository matches the
project and falls back only when the stand has one live entry; missing or ambiguous
selection fails closed with `stand_working_copy_ambiguous`. Submission resolves the
selected component's repository and branch, verifies the requested branch against
the live branch and sends only that repository to the existing coordinator, so a
multi-repository delivery is represented by one request/task per selected
repository. History and both sync operations reuse the same repository+branch
selection, while the busy lock is scoped to the selected machine and working-copy
root. Access is rechecked even on cache hits.

`standDeliveryAgent.ts` executes a fixed Node program through the stand machine's
agent. Real paths, Git common directory and origin are checked against the
project's allowed directory and selected repository. Submission reads the exact
HEAD and verifies the current branch, but never pushes or fetches. Core forwards
`{repository, branch, targetBranch:'dev', headSha, title, author}` to
`POST /v1/candidates/branch`; author is the authenticated Core user.

Stand failures use the specific codes listed in Shared `STAND_ERROR_CODES`.
`sync-dev` first runs `git status --porcelain --untracked-files=no`: tracked
changes fail with 409 `stand_worktree_dirty` before any fetch or merge, while
unmerged entries of a previous conflicted sync still return `conflicts`. A
failed `git fetch origin` is `stand_fetch_failed`; a Git spawn hitting its
60-second limit is 504 `stand_git_timeout`. Core checks `timedOut` of the agent
command before parsing its output (504 `stand_agent_timeout`), and a rejected
`machines.exec` (dropped agent) is 409 `machine_unavailable`. Other program
codes stay 409; unparseable output stays 502 `invalid_stand_agent_response`.

Outbound Delivery Control credentials are configured separately from Core's
hashed inbound integration tokens. `VC_STAND_DELIVERY_PROJECTS` is a JSON object
keyed by Core project id, each entry containing `url` and the project's operator
`token`. Missing configuration returns 503; there is no global-token fallback.
`BuildOptions.standDeliveryIntegration` and `standDeliveryFetch` inject the same
concrete adapter in tests or managed hosts. Tokens are sent only as Bearer headers;
redirects are refused and upstream error bodies are not exposed.

`standDeliveryCoordinator.ts` reads `GET /v1/status` with a 10-second per-project
cache, invalidated by submission. It joins persisted branch candidates with task
and attempt status: candidates may be in `candidates` or `tasks[].candidate`, and
tasks may be top-level or nested under `runs`. Optional status `events` apply
`candidate.branch_submitted` and `attempt.integration_*` transitions. Public states
are `submitted`, `gating`, `integrated`, `rejected`; a rejected gate log tail is
limited to 16 KiB. History is reconstructed from the coordinator after restart,
not synthesized from local submissions.

For non-success responses, Core reads a bounded error body (4 KiB cap), cancels
the remaining stream, and accepts only a JSON object containing a single `error`
string from Shared's `STAND_DELIVERY_ERROR_CODES`. Those refusals preserve the
coordinator's 400/403/409/503 status. Unknown codes, extra fields, malformed or
interrupted bodies, bodies reaching the cap, and other statuses retain
`stand_delivery_request_failed` (409 for upstream 409, otherwise 502). No upstream
diagnostics or other body fields are returned or logged; route shapes are unchanged.

Sync runs `git fetch origin` followed, only on success, by
`git merge --no-edit origin/dev` in the live copy. `behind` counts commits still
missing after that attempt. Conflicts return `merged:false` and NUL-parsed file
names; Core never resets, aborts, cleans or pushes the working copy. Other Git
failures return an error. Concurrent delivery/sync requests for the same working
copy are rejected while a mutation is in flight. Vite/HMR can observe merged
files directly; restarting Storybook remains a client/operator action.

Operator commissioning remains separate: supply each project's coordinator URL
and token, deploy the coordinator branch-candidate API with persisted status
metadata, and exercise the Make push → delivery → sync flow on a real stand.

## Dev stand access proxy

The implementation of **standProxy** is `apps/server/src/standProxy.ts`
(`StandProxy`, `forward`, `admitted`, `standHeaders`, `standCookies`); assembly
and Identity authentication are in `apps/server/src/server.ts`. Regression
coverage is in `standProxy.test.ts`, `standProxyPool.test.ts` and
`routes/rest.apiTokens.test.ts`. Before SCU-64, protected lease admission and
its access handler accepted only the Core cookie, explaining a 401 for a
thin-client iframe whose credentials lived on its backend.

`standProxy.ts` registers `POST /api/dev-stand-access {projectId, standId}`
outside Kanban's `/api/projects` proxy. It accepts a Core session cookie or
`Authorization: Bearer` with a full-access API token or session, and requires
project membership, then reads `GET /api/projects/:id/dev-stands/:standId` from
Kanban with an exact-request user capability. Only the returned `machineId`
and validated `gateway.port` select the upstream; clients cannot supply a
target machine or TCP port. The shared response is `{url, expiresAt}`, with
`expiresAt` expressed as Unix milliseconds.

Allocation is serialized. Leases are keyed by user, project, stand, requested
port, injection mode and effective hostname; target changes replace the matching
lease. Without `VC_STAND_PROXY_PUBLIC_HOST`, the effective hostname comes from
the request Host (normalized by URL parsing, without its port). Different page
hostnames, such as `localhost` and `127.0.0.1`, receive separate listeners and
matching origins so the browser sends its host-scoped Core session cookie.
With `VC_STAND_PROXY_PUBLIC_HOST` configured, its hostname is used for both the
origin and reuse key, so different request hosts still share the same lease.
Each hostname-specific lease consumes a pool port. The disabled or exhausted pool returns HTTP 503 with
`stand_proxy_unavailable`. Requests and stream traffic renew the one-hour idle
deadline; expiry and Core shutdown close listeners and all their connections.
HTTP GET/HEAD requests for public application frontend artifacts bypass session
and membership checks, but still require a live, unexpired lease. The raw path
without its query must match the following expression and contain no `.` or `..`
segments:

```regex
^/applications/[a-z][a-z0-9-]+/[a-zA-Z0-9_-][a-zA-Z0-9_./-]*$
```

These requests forward no cookies, including lease-prefixed stand cookies.
This supports credential-free manifest and SRI asset loading inside stand previews.
Every other HTTP request and every WebSocket upgrade authenticates the cookie
or Bearer credential against the lease owner and rechecks project membership
before opening a tunnel. Bearer admission uses the mutating-method auth policy
even for GET and upgrades, so read-only API tokens cannot enter an interactive
stand. If a request carries both credentials and session lookup returns no user,
`StandProxy.admitted` retries with the Core cookie alone. This allows a stand's
own Bearer token alongside a valid Core session. A recognized user who does
not own the lease still fails the check. The credential
is consumed by Core and stripped before forwarding to the stand; the existing
`sxs_<leaseKey>_` stand cookie namespace remains independent.
A positive check is reused for the same cookie and Authorization header for
`ACCESS_CACHE_MS` (15 s); refusals are not cached. Membership and user-stand
target lookup occur on cache misses, not on every admitted request. User-stand
leases validate the current target through `userStand` and `sameTarget` instead
of the project membership branch. Inspector loaders receive both arguments, but
`server.ts` passes Authorization alone to `app.inject` when it is present;
otherwise it passes the cookie.

Machine HTTP requests go through a keep-alive pool per lease and machine port (`http.Agent`,
`TUNNEL_POOL_SIZE` = 16 tunnels, LIFO): a tunnel is set up through the agent with several round trips,
which took ~3 s per request from a loaded remote Mac (RTT ~255 ms), and Vite dev stands with hundreds of
modules hit the 15 s `CoreTunnel` connect deadline (`Tunnel connection timed out`, 502) when every request
opened its own tunnel. Extra requests wait for a free pooled tunnel; a tunnel ended by the stand (idle
keep-alive close) is destroyed and leaves the pool; `connection`/`keep-alive` response headers of the
pooled upstream are not passed to the browser; an interrupted response still destroys its tunnel.
Idle pooled tunnels are dropped after `TUNNEL_IDLE_MS` (3 s), before the stand closes idle keep-alive
connections (Node/Vite: 5 s), and a GET/HEAD whose pooled tunnel fails or gives no response headers
within `POOLED_RESPONSE_TIMEOUT_MS` (20 s) is retried once on a fresh tunnel (prod 2026-12-03: two of
~320 Vite modules got 502 and two hung, so the stand app never started).
WebSocket upgrades keep one dedicated tunnel each. Tests: `standProxyPool.test.ts`.

Lease cookie keys are the first 32 hex characters of HMAC-SHA256 using Core's
persistent session signing secret and
`JSON.stringify([user, projectId, standId, port ?? null, inject ?? null, hostname])`,
where hostname is the effective hostname described above. Recreating a lease
after Core restarts preserves its `sxs_<leaseKey>_` cookie prefix, even if the
allocated listener port changes. User, project, stand, requested target port,
injection mode, hostname and secret isolate cookie namespaces; rotating the
secret changes the prefix. Core passes its existing session secret to
`StandProxy`; no additional secret is generated for leases.

Only cookies beginning with that lease's `sxs_<leaseKey>_` prefix pass
upstream, with the prefix removed. Response Set-Cookie names receive the prefix
and Domain attributes are removed. If a request contains `x-vc-csrf`,
`standHeaders` replaces its value with the matching stand's unprefixed
`__Secure-vc_csrf` or `vc_csrf` cookie value. Without that stand cookie it does
not forward the Core CSRF header. Core authorization and internal forwarding
headers are stripped. Host becomes `127.0.0.1:<gatewayPort>`; an Origin equal
to the leased proxy origin becomes the gateway origin, while foreign origins
remain unchanged. SSE responses stream without buffering and WebSocket upgrades
retain their initial bytes in both directions. A local user-stand lease may also carry same-origin path routes. The longest segment-boundary match wins; HTTP and WebSocket use its target port, and `stripPrefix` optionally removes the matched prefix while preserving the query. Host becomes the configured localhost target, and Origin/Referer are rewritten to the stand's original origin. The inspector script paths are handled before route selection. Response ACAO for that original origin is rewritten to the lease origin, and absolute redirects from the routed target return through the lease path.

Each lease remembers the Core parent origin at creation: the lease scheme plus
the request Host passed to `access()`, including its port. Reusing a lease keeps
that original parent. Forwarded enforced CSP `frame-ancestors` directives gain
the parent and lease origins, including every policy in multiple or comma-joined
headers. This permits nested Make previews when the outer Core page and the stand
use different ports; browsers check every ancestor, not just the immediate frame.
Directives containing `'none'` stay unchanged. `X-Frame-Options: SAMEORIGIN`
is removed when enforced CSP already has `frame-ancestors`; otherwise it is
replaced by an additional CSP policy `frame-ancestors 'self' <parent> <lease>`.
Other directives, report-only CSP and other X-Frame-Options values are preserved.
Responses without framing headers receive no new policy.

Internal callers can opt in with
`standProxy.access(user, project, stand, host, port?, { inject: 'make-inspector' })`.
The injection mode is stored on the lease and included in its reuse key, so
ordinary callers retain separate, unmodified leases. The public access route
does not accept this option. `htmlInject.ts` buffers eligible UTF-8 `text/html`
responses, decodes gzip/Brotli/deflate, and inserts the external inspector before
`</head>` (or after the opening `<body>`). Its URL uses the lease's configured origin and the path
`/api/make/inspector.js`, including behind TLS termination. On injected leases the proxy answers
`GET /api/make/inspector.js` itself through `deps.inspectorScript` (Core injects its own
route with the caller's cookie and optional Authorization header), so the stand's Core version never has to serve it;
ordinary leases forward that path to the stand. Inspector-enabled leases also
inject `<script src="<lease origin>/__sislexa/preview-inspector.js"></script>`.
Core serves that path through its Reader proxy at
`/api/preview/inspector.js?parentOrigin=<encoded lease parent origin>` and forces
`Cache-Control: no-store`. After authenticating the lease owner, the proxy passes
the saved parent origin, request cookie and optional Authorization header to
`previewInspectorScript`. Core forwards those credentials to `app.inject`, because its `/api/preview*` routes
require a session even when Web Reader serves the script publicly. Non-2xx
script responses and retrieval exceptions become an empty HTTP 502 response,
so upstream authorization errors are never served as JavaScript.
The saved parent origin, including its port, is used
instead of the script request Host or query parameters. Both scripts must pass
the HTML helper's CSP checks before the response is rewritten.
Rewritten responses receive a
byte-accurate Content-Length; Content-Encoding and stale entity validators are
removed. Enforced CSP must allow the script; restrictive or unrecognized source
policies and documents with CSP meta tags are left untouched. Non-HTML bodies,
unsupported encodings, partial responses, HEAD, SSE, and WebSocket upgrades pass
through without rewriting; chunked HTML (Storybook's dev server) is buffered and
rewritten with Transfer-Encoding dropped in favour of Content-Length. Invalid compressed HTML or
documents without an insertion point retain their original bytes and headers.

Make's `makeStand` preview adapter and `storybook/open` for `stand:` workspaces
request inspector-enabled leases. When stand proxy ports are disabled,
`storybook/open` issues a random, HttpOnly, SameSite=Lax bridge cookie scoped to
`/api/preview` (Secure on HTTPS). Core keeps a bounded, 30-minute session registry
binding each token to the authenticated user and the exact machine origin/port.
Cookies have distinct names per origin so multiple Storybooks can remain open.
This works with the existing Make client, which rebuilds story frame query strings.
`readerBridge/proxy.ts` registers a Core response hook before either embedded or
remote Reader, using the same `htmlInject.ts` helper on buffered HTML. It removes
stale validators and encoding, corrects Content-Length, and marks rewritten
responses private/no-store. Conditional request validators are removed for Make
sessions so an ordinary cached preview cannot suppress the initial injection.
Reader authorization still checks machine access on every request. Missing,
expired, forged, other-user or other-origin sessions receive ordinary Reader
responses; non-stand workspaces do not issue an inspector cookie. The opt-in lasts
for the browser's machine-origin session, including other preview tabs for that
same origin, until expiry; it does not depend on a caller-supplied injection flag.

`AgentRegistry.connectCoreTunnel` returns a Duplex using the agent's existing
tunnel frames. It waits for connection acknowledgement, bounds data frames,
observes agent pause/resume and WebSocket bufferedAmount, and pauses remote
reads when the Duplex fills. Agent disconnect/error closes the stream. The
MachinesService port also supports remote Machines through the authenticated
`/internal/machines/core-tunnel` WebSocket byte stream.

## Automatic agent bundle offers

The same agent WS handler uses `monitorAgentSocket` for liveness: a ping every
15 seconds has a 45-second deadline (`VC_AGENT_PONG_TIMEOUT_MS`), refreshed by
every inbound message. A silent timeout or ping failure unregisters the machine
before terminating the socket. Running execs retain their IDs for a 30-second
reconnect grace (`VC_AGENT_EXEC_RECONNECT_GRACE_MS`); other work fails immediately. `machinesBridge/proxy.ts` monitors each leg independently, since
automatic proxy pong replies do not establish companion reachability.
`AgentRegistry.unregister(agentId, socket)` checks socket identity, and
`attachAgentWs` drops application messages from replaced connections.
Late events therefore cannot remove or affect a successor connection.
The WS tests cover bounded eviction, matching pong, replacement races and
exec after automatic recovery of the published companion; proxy tests cover
either leg becoming silent. See [agent lifecycle](machines.md#подключение-и-жизненный-цикл).

`agents/wsAgent.ts` catches message and pong dependency failures, logs them and
closes the affected socket with retryable code 1013. This includes a failed
Identity `agent_update_sent` audit after the update offer was sent. Close cleanup
runs before the asynchronous last-seen write; its rejection is logged. Queued
messages and in-flight registration cannot revive a closed connection.
`agents/wsAgent.test.ts` verifies Identity RPC failure and recovery in a separate
Node process with `--unhandled-rejections=strict`. Registry change notifications
also catch rejected async subscriber promises (`agents/registry.test.ts`).

After a successful `agent.register`, `apps/server/src/agents/wsAgent.ts` treats
`systemd`, `launchd`, and `android` as supervised runtimes. When the bundle returned
by `servedAgent()` is strictly newer than the reported agent version, Core sends
`agent.update { version, sha256 }` once for that WebSocket connection and records
`agent_update_sent`. Equal or newer agents are never offered a downgrade. Missing
or unknown supervisors retain the registry's version-gated `agent.updateAvailable`
hint instead of receiving the automatic update command. A repeated registration
frame on the same connection is ignored.

The local compatibility contract in `packages/shared/src/agentProtocol.ts` widens
only the registration message's optional `supervisor` to include `android`, because
the pinned `@sislexa/agent-contracts` archive predates that owner-side extension.
The server consumes this widened `AgentToServer` type; the remaining owner protocol
and the dev-process extensions keep their existing sources.

### Project copy sync before a turn: the fetch is throttled (2026-11-18)

`ensureProjectMainCurrent` (`server.ts`, script `projectMainRefreshScript`) runs on the project machine
before every Workspace turn of a Git project. Its only network step, `git fetch origin <base>`, used
to run on every turn; over a slow link it added 8–9 s to each answer (measured on production: two
`/internal/kanban/exec-stream` calls of 6.3 s and 2.3 s inside one turn while the CLI itself took
1.7 s). The script now keeps a stamp `<git-dir>/vc-autosync-fetch-<branch>` and reuses a fetch that
succeeded less than two minutes ago. Everything local still runs on each turn: the status check,
the automatic stash, the return to the base branch and the fast-forward to the already fetched ref.
A copy without the remote ref always fetches. The script uses `fetch --quiet --no-tags`
and `merge --ff-only --no-stat` to keep file statistics out of the agent's 200 KiB
output buffer. It emits the optional `AUTOHEAL` and required `BASE_SHA` only after
verifying that HEAD equals the remote ref.

The turn `onError` handler runs without an awaiting caller. A conversation deleted while its turn
is failing rejects the queue writes (`conversation not found`); the handler catches that, logs
`[turns] failed turn could not be queued` and still broadcasts `claude.error`. An escaping
rejection there terminated the whole server process.

### Cold-start history boundaries

`ChatRepo.historyText(userId, conversationId, untilMessageId)` feeds every turn that has no engine
session (Chat and Required, tool-free servers, model API applications). It stops at the message
the turn answers: a message queued behind a running turn is stored after it, and an unbounded
prompt made the model answer the queued question. A user-stopped answer (`meta.stopped`) stays in
the prompt as a note (`STOPPED_EMPTY_NOTE`, or the partial text closed with
`STOPPED_PARTIAL_NOTE`); without it the next turn saw an unanswered request and carried it out
again.

A question sent while a stopped public answer is still being settled (`hasPendingUser`) is no longer
rejected with `ACCOUNTING_PENDING_MESSAGE`: a stored message (new, edited or retried) goes into the
conversation queue, which is paused with `pauseReason: 'accounting'` and resumes after settlement.

## Studio plan and remarks

Core exposes one installation-wide plan under `/api/studio/plan`. Administrators can read and write,
developers can read. Other roles and developer writes receive 404 before plan lookup.
See `packages/shared/src/studioPlan.ts`, `apps/server/src/routes/studioPlan.ts` and `studio/plan.ts`.

- GET returns the current plan (empty version 0 before import). GET `/versions` returns
  `{versions}` with complete plan revisions, newest first, including author and updatedAt (epoch ms).
- POST `/import` accepts `{sections, expectedVersion?}`. Each section has a positive integer number,
  title and tasks. Supply explicit task numbers such as `"1.5"` alongside title, status, server, ui,
  check and evidence. Reordering preserves identity. Omitted tasks retire their numbers.
  POST `{restoreVersion, expectedVersion}` to the same endpoint to restore archived sections
  as a new revision, reviving their original numbers and retaining current remarks.
- PUT `/tasks/:number` requires expectedVersion and at least one of status or evidence.
  Stale versions and competing writes return 409. Reload before retrying.
- GET `/tasks/:number/remarks` returns `{remarks}`. POST `{text}` creates an open remark.
  PATCH `/tasks/:number/remarks/:id` edits text or status (`open`, `resolved`).
  Both return the remark and advance the plan version.
- SettingsRepo stores immutable JSON snapshots (plan, retired numbers and remarks) in
  `app_config` under `studio.plan.v1.` plus the zero-padded revision. A unique key insert
  commits each change atomically. No UI source file or model call is required.

## Studio live Workspace evidence (2026-12-20)

POST `/api/studio/workspace` with action `open` returns HTTP 409 with
`{"error":"studio_workspace_busy"}` while the same user is opening or holding a project.
Only this conflict is retryable by Studio. No model request has been sent for the waiting scenario.

`apps/server/src/routes/studioWorkspace.ts` runs a Studio scenario on a temporary real project: the model calls
`studio_read` then `studio_submit` (tools of the history MCP, offered only while the job is active), the report is
saved as a card and `result.md`, and `verify` matches them. The chat reply is not compared literally: a real model
prepends a remark and a conversation in plan mode wraps the reply in a questions block, so `carries()` only requires
the final reply to contain the entire normalized report (letters and digits, JSON escapes dropped).
Earlier progress messages are allowed. `verify` returns the
saved report as `answer`; the UI runs the scenario criteria on it.

## Studio source freshness and rechecks

`packages/shared/src/studioFreshness.ts` defines the GET contracts. An administrator or the
shared mode creator can read `/api/studio/freshness?itemId=...` (current revision and all
confirmed versions, optional `revision`) and `/api/studio/freshness/reports?itemId=...&revision=...`.
Built-in items require an administrator. Missing confirmation gives `unknown`.
Only fresh versions have `recommended: true`. A failed recheck keeps the previous fingerprint
and blocks recommendation until success.

`studio/labFreshness.ts` records successful Lab runs with explicit checks, a complete source
snapshot and no replay or capability draft. It tracks the shared mode and, for administrators,
applied built-in texts. Dependencies use the observed MCP input/output schemas grouped by tool
name, provider and model catalog entry, stored KB document bodies from usage sections and
applied built-in revisions. File-only KB topics have no row in `kb_documents`.
`db/repos/freshness.ts` stores hashes and version history. Source changes enqueue all affected
revisions through the dependency index. Reading status and running the worker also compare
current sources. A single pending field per version coalesces events.

`VC_STUDIO_RECHECK_DAILY=1` enables daily queueing (off by default).
`VC_STUDIO_RECHECK_BUDGET_USD` defaults to zero. The UTC daily limit counts rechecks only.
Inject `BuildOptions.studioRechecks.execute` to run checks. Core supplies the target fingerprint
and remaining USD limit. The executor must enforce that limit and return result and cost or
`budget_exhausted`, which leaves work pending. There is no default paid Lab executor.
The worker serializes drains per database instance. Tests live in `studio/freshness.test.ts`.

## Background mode trials (2026-12-30)

`lab/modeTrials.ts` repeats a user's request in another processing mode after the
answer is saved (`onAnswerSaved` in `turns.ts`) and compares the two answers. The
contract and the statistics are in `packages/shared/src/modeTrials.ts`; the table
`mode_trials` keeps numbers, type, complexity, a neutral topic and the verdict,
never the texts of the request or the answers.

- A `code_change` or `interface` request with no file changes on either side is `limited`
  (`comparableTrial`): without a laboratory stand the repeat cannot edit Make files and only
  offers a plan. The route applies the rule to records saved before it.
- Settings live in app config `mode-trials.v1`: on/off, `defaultProcessing` of new
  chat and Make conversations, `compareWith`, share of requests and a daily
  budget (UTC day). They are off by default. `GET /api/admin/mode-trials` and
  `PUT /api/admin/mode-trials/settings` are for the administrator.
- A repeat is a laboratory run with `spec.trial` and `rehearsal`: writing calls are
  imitated, files of a Make stand are a copy from before the answer, and
  `read`/`grep` on the machine are passed through (`LabEffects.liveReads`).
- `servicePaid` turns skip the billing account and the chat limits and send no events
  to the user. The conversation is archived at once and deleted after the run
  together with its experiment, so it never reaches the usage report.
- One repeat runs at a time, up to 20 wait in memory. Skipped requests are stored
  with a reason (command, stopped answer, budget, queue).
- Files attached to the request are read from its own conversation (`attachmentSource`,
  honoured only with `labRun`); a file that cannot be read fails the repeat. The judge
  is told how many files there were but does not see them.
- Time, price and tool calls of both sides come from turn stages (`buildTurnTrace`, without
  the thread summary): `meta.durationMs` of an answer given by the dispatcher is a few
  milliseconds. The repeat uses the model the user chose, not the dispatcher's one.
- An unanswered form at the end of the copied history is dismissed by the runner;
  otherwise the turn fails with «Lab conversation busy».
- The judge is the `VC_ROLES_READ_MODEL` model. It sees both answers in random order
  without mode names. A repeat that needed a real action is `limited`: it gets
  a type and complexity but no winner and stays out of the averages. So is every
  request judged to be an `operation`: the user's turn acts, the repeat only rehearses.
- `recover()` closes trials left by a stopped process and removes their runs.

## Instruction laboratory (2026-12-23)

`retryRun` in `lab/admission.ts` copies technical check outcomes from
`run.result.checks` into the queued retry, including nested revisions.
The retry keeps the original machine and run reference, clears the conversation
and timestamps, and does not inherit the previous answer or cost.

Turn actions live in `routes/turnActions.ts` under `/api/conversations/:id/turns/:turnId/actions`.
GET reports availability per action, optionally scoped by attempt, stageId and targetModeId.
POST `/open-in-studio` pins the selected attempt (latest unexpired by default) in the snapshot API URL.
Opening does not extend retention. Missing attempts return 404 `snapshot_not_recorded`.
POST `/save` requires conversation ownership. Admins can save a test in `lab_tasks` using the same
history import as `/api/lab/tasks/from-conversation`, anchored at the attempt's last message.
A reference replaces the expected answer of an owned saved task by taskId and keeps its original prompt
and history. The expected answer is review data. Saving does not start an experiment.
Editors can save a skill, instruction or scenario in `mode_capability_drafts`. The returned href
reads the draft after checking mode edit access again. Draft text and sourceRef stay outside the active
mode until an editor explicitly incorporates the reviewed content through the normal mode save.
Snapshot and import text use the operator redactor.

**Turn diagnosis (12.2).** GET `/api/conversations/:id/turns/:turnId/diagnosis` returns the
owner's list of findings for individual stages and attempts. The contract is in
`packages/shared/src/turnDiagnosis.ts`. The pure classifier in `apps/server/src/turnDiagnosis.ts`
keeps transport `errorReason` intact. Evidence contains normalized signals, counts and check
indices only. Text from claims, prompts, tool calls, errors and checks stays out of the response.
The attempt records required mode instruction IDs for comparison with the sent block manifest.
An attached item alone does not prove delivery. Storage truncation is independent of actual
cold history truncation. The latter confirms context overload, while input at 90% of the
model window suggests it. A failed tool alone does not imply a wrong choice. Explicit
forbidden-tool checks identify rejected calls. An unmatched action class suggests a wrong tool.

POST `/api/conversations/:id/turns/:turnId/diagnosis/:code/confirm` accepts `{ replayId }`
(the Lab run ID). A passed, owned replay must match the source conversation, turn, model stage
and attempt. A later control for the same task of the same experiment can also qualify for
the original Lab turn. The server requires evidence specific to the finding, such as a
restored required block or measured input below the threshold. Unsubstantiated controls
return 409. `turn_diagnosis_confirmations` links the source stage, code and item to the run.
GET computes findings from available records and adds confirmed experiment and replay links.
Findings that depend on snapshot data may disappear after snapshot expiry.

**AI Studio experiments and stage optimization (10.1–10.2).** Import examples with
`POST /api/lab/tasks/from-conversation`, add checks and run one chat variant through Lab.
`POST /api/studio/experiments` binds a finished personal Lab experiment (`baselineId`, no
project, live shared mode or replay, checks on every task) to one immutable policy per user
and tenant. Use inline capabilities to pin mode content. The policy sets `goal`, `minQuality`
(0–1), `maxAttempts` and `budgetUsd`. GET lists baseline IDs. GET `/:id` returns the
baseline, diagnoses, trials, deltas and remaining limits. The journal in `app_config`
references separate Lab experiments. An atomic conditional update and Lab insertion
reserve one attempt per batch. Only one batch can run at a time.

`POST /api/studio/experiments/:id/trials` always requires `confirmedBudgetUsd`.
Phase `manual` takes a Lab variant and reuses the saved tasks, checks, history and repeats.
Phase `stage` takes a diagnosis's `runId` and `source` plus a variant with one model or
capability edit. It uses Lab snapshot replay. Phase `dependents` takes the passing stage
trial's `previousId` (Lab experiment ID), reruns its task once and checks downstream
stages in order by kind and tool. Phase `full` takes the verified dependent trial ID
and runs the original suite with that variant. No phase starts automatically.
Admission uses Lab's upper estimate. Actual cost replaces the reservation on completion
when available. Provider calls already in flight can exceed that estimate.

Deltas are trial minus baseline over the corresponding scope. Quality is the fraction
of passing runs, stability the fraction of repeated tasks passing every repeat.
Unknown metrics remain null. See `packages/shared/src/studioExperiments.ts` and
`apps/server/src/routes/studioExperiments.ts`.

**AI Studio transfer and comparison (10.3–10.4).** Under the same
`/api/studio/experiments/:id`, GET `/transfer/:run` derives a draft from a passing
baseline run with verified checks and retained tool activity. The calls must have
structured arguments and match the run. Simulated calls are ineligible. The draft
includes one call per step, observed parameter types, named prohibitions, mistakes,
recovery instructions, small/local prompts and a proposed operation for repeated
sequences. The proposal does not execute code.

POST `/comparisons` with `action: start`, `confirmedBudgetUsd` and a plan freezes
new examples, independent examples, targets and personal dependent chat mode
versions. Supply a source run ID or custom instructions for every target. Lab
runs each model with and without the instructions in one parallel batch, subject
to lane and machine limits. Each explicit `advance` runs the next batch
(independent examples, one batch per dependent mode, then the original suite).
Each launch requires its own budget confirmation. Before advancing, `recover`
with `confirmStrong: true` can run the source model once per failed task in the
latest non-suite batch with a verified source. Recovery and retries contribute
to costs. Recovery cannot erase a failed check. Use `cancel` for the active batch
and GET the experiment for progress and scores.

Candidate deltas compare against the matching unassisted model. Suite deltas use
the original baseline. A winner requires complete results, known costs, threshold
quality in every batch and no lost passing example or repetition against the paired
control or original suite. The lowest total cost wins. `publish` takes the
comparison ID and winner variant ID and rechecks dependent revisions. It changes
the experiment's saved edition only. `rollback` restores the previous edition.
Neither action modifies ordinary turns. See `studioExperiments.ts` in Shared
and `routes/studioComparison.ts` in Server.

### AI Studio — сквозная приёмка (12.4)

Server coverage map, paths relative to `apps/server/src`. Entries identify assertions in source.
Execution results belong to the test run for the corresponding revision.

`routes/studioAcceptance.test.ts` — `follows selected blocks through chat, replay, comparison, skill verification and rollback`.
A workspace mode selects a required rule and excludes another rule for the task.
The server stores the chat request and attempt. Lab replays the model stage in a separate
conversation. Comparison and the skill draft refer to the original attempt. Saving the draft
alone leaves the active mode unchanged. The editor saves its content in version 2 and a
Lab variant dispatches the skill with a predeclared answer check. The test checks stored
blocks, stage outcomes, token counts, costs and per-item frequency separately for work and Lab.
Rollback creates version 3 with version 1 content. The next turn must reproduce the original
manifest while retaining the original snapshot. The executor supplies deterministic model
responses and usage. A passing skill check proves this case only. The multi-user trust level
`verified` is a separate calculation.

The Lab workspace variant defaults to `execTarget: 'none'`. Both dispatch and the
solution request can use plan permissions with execution disabled and no separate
system prompt. The test executor identifies dispatch by the first line of
`dispatcherPrompt`. It returns the solution marker only when the full skill text
reaches the model. The replay and this skill trial are separate Lab experiments.

| Server criterion | File | Test title | Scope |
| --- | --- | --- | --- |
| Migrations | `db/studioMigration.test.ts` | `upgrades legacy Studio runs and stages twice without losing results` | Added. SQLite upgrade and reopen, existing result, replay index and stage columns. PostgreSQL upgrade remains untested here. |
| Compatibility | `routes/studioModePreview.test.ts` | `leaves legacy requests identical with or without a draft preview` | Legacy request equality before and after preview. |
| Compatibility | `routes/studioModes.test.ts` | `confirms only complete paired Lab passes and invalidates changes without changing chat` | Paired Lab evidence and invalidation on change. |
| Isolation | `routes/stageReplay.test.ts` | `sends the exact input with only draft blocks replaced (draft=%s)` | Separate replay conversation, original messages intact, no external execution. |
| Permissions | `routes/stageReplay.test.ts` | `hides both routes from another user and rejects invalid drafts` | Foreign owner denied replay and history. |
| Budgets | `routes/labBudget.test.ts` | `calibrates Haiku from recent owner charges and rechecks the budget on start` | Owner charges and a fresh budget check on start. |
| Cancellation | `lab/runner.test.ts` | `stops a run at its deadline and cancels an experiment` | Deadline and experiment cancellation. |
| Cleanup | `lab/isolation.test.ts` | `cancels the turn, revokes access and removes its files despite retention` | Access revocation and sandbox file removal. |
| Recovery | `lab/runner.test.ts` | `closes abandoned Lab runs on recovery and preserves completed results` | Added. Repeated recovery closes queued and running work and keeps passed results. |
| Recovery | `lab/journal.test.ts` | `admits 240 isolated runs, enforces both caps and pages the owner journal after restart` | Journal pagination after runner restart. |

### AI Studio modes and compatibility

`GET /api/studio/modes` returns the active owner's personal modes, archived modes and system templates
(`CONVERSATION_ASSISTANT_MODES` and the resolved system operator for administrators). Create and edit through
`POST /api/shared-modes` and `PUT /api/shared-modes/:id`. Studio `POST /api/studio/modes/:id/copy` takes
`name` and the current source `version`. It snapshots the configuration and pins the parent id/version without
copying grants or revision history. `PUT .../:id/archive` takes `version` and `archived`. Archiving hides the mode
from active catalogs and keeps existing conversations intact. The new routes scope personal reads by creator
even for admins. Legacy shared-mode administration keeps its own permissions.

Run two saved personal modes as variants in one Lab experiment with checks on every task. The runner records
mode versions and dependency hashes in each owned mode's run result. `PUT /api/studio/modes/:id/compatibility`
takes the current policy revision (initially 0), experiment id, main and adaptation variant ids, restrictions
and an optional rule. Both variants must pass every task and repeat on distinct models without draft overrides.
The server stores one comparison per target provider/model under an owner-specific key in `app_config`,
using compare-and-swap independently of mode versions. `GET .../:id/compatibility` rechecks the experiment,
run results, mode versions, capability entries, order, disabled context, permissions, personal instructions
and builtin registry hashes. Missing or changed evidence yields `stale`. `POST .../:id/preview` takes
`model`, `text` and `machine`. Rules default off and may require a substring or a machine. Only a verified
match selects the adaptation. Preview makes no model calls and ordinary chat does not consume these rules.
See `routes/studioModes.ts`, `studio/modeCompatibility.ts` and the shared `studioModes.ts` contract.

### Experiment execution

**Mode editor (4.2).** POST `/api/studio/mode-preview` accepts a `draft` (shared mode input)
or an editable, accessible `sharedModeId` with optional draft overrides, optional `conversationId`
and optional `blockOrder` (null selects legacy order). Without a conversation it uses account
settings. Missing or inaccessible resources return 404. Invalid orders, excluded required mode
instructions and unavailable models return 422. Preview neither applies the mode nor runs the dispatcher.

The response uses the conversation context snapshot contract. `promptPreview` contains the ordered
static context, text, cost estimate and orderRevision. The conversation inspector and the turn
share `compileContext` and `prompt/modeAssembly.ts` for required-only exclusions, fixed sources,
classification and stable ordering. Merged console and explorer hints retain both ordered itemIds
and one revision over the IDs and rendered text. Compare them with the last ordinary dispatch via
`turnTotal.blockCheck`. Runtime history, user text, tool hints and message-dependent dispatcher
choices are outside the static preview. Legacy turns retain their original separators.

**Request block order (4.4).** The owner (`createdBy`) reads or updates
`/api/shared-modes/:id/block-order` with GET or PUT. PUT takes the current mode `version` and
`blockOrder`. GET `…/history` lists revisions. POST `…/rollback` takes `version` and optionally
`orderRevision`, appending a new revision of the previous or selected order. A conflict returns 409.
Order history lives in `shared_modes.mode_json` separately from capability text. A null order
selects the original assembly, including its original separators. The suggested explicit order
is `DEFAULT_BLOCK_ORDER` in `packages/shared/src/blockOrder.ts`. All groups occur once, with
`rules` first. Invalid orders return 422 with `issues`.

An experiment uses `variants[].capabilities.blockOrder` and a stage replay uses `draft.blockOrder`.
An order-only override keeps the original capabilities. `prompt/requestOrder.ts` orders ranges
within each transport field, keeping system and user fields separate. The cold-start builder
reports the retained history boundary before attachments. Model snapshots carry `orderRevision`,
the explicit order if present, and groups on the UTF-8 ranges in `blocks`. Legacy snapshots can
still be replayed as saved. An order override needs grouped ranges and refuses opaque input.
`orderChanged` counts as a capabilities difference, comparable on the same model.


**Check coverage (9.1–9.2, SISL-1021).** The Core contract lives in
`packages/shared/src/labCoverage.ts`. A task check can name an `itemId` and optional
`dependencies`. Builtins use registry IDs and revision numbers, visible shared modes
use their ID and version, and mode capabilities use `<modeId>:<snapshotItemId>`
with the same content hashes as turn snapshots. Scenarios have their own scope.
Stage IDs are `stage:dispatcher`, `stage:assembly`, `stage:model`, `stage:tool` and
`stage:summary`. Legacy checks target the shared mode or the model stage.

`kind: technical` runs before lane admission in `lab/technical.ts`. A technical-only
task creates no conversation, calls no model and contributes zero estimated and
actual cost. Mixed tasks save technical outcomes before the model queue. The
`probe.type` selects JSON Schema validation of a supplied tool input schema,
MCP initialization (Core history, remote or console), agent permission for the
caller, item byte size and optional maximum age (unknown timestamp fails),
a substring condition on input, or conflicting allow/deny rules for the same
condition and action. `kind: behavioral` wraps an existing assertion in `expected`
or uses `tool_parameters` for JSON argument equality. It uses the normal budget
and lane. `lab/behavioral.ts` correlates tool results by call ID and reads Codex
completion evidence. A failed call followed by a successful call of the same tool
counts as recovered. The report distinguishes `tool_defect`, `wrong_tool_choice`
and `false_trigger`. Raw parameters are used in memory for comparison.

Each outcome in `lab_runs.result_json` retains its index and revision map.
Behavioral checks use the turn snapshot and shared mode by default. Explicit
dependencies restrict this set, always including the target. Technical checks
use the catalog at execution. `lab/checkStatus.ts` treats missing or changed
revisions as stale, including legacy results without revision evidence.
GET `/api/lab/coverage?scope=item|mode|stage|scenario&limit=10` returns current
counts by target, items, missing IDs and per-run check counts newest first
(limit 1–100). The latest verdict per project, task input, variant, check index
and definition counts. A current failure takes precedence over stale, then passed.
GET `/api/lab/coverage/:itemId` includes expectations and latest verdicts.
POST `/api/lab/coverage/affected` takes `itemId`, `fromRevision` and `toRevision`
and lists only latest checks recording the old revision for that ID when
the revisions differ. All three views filter experiments by owner in SQL.

**Experiment budgets and queue (9.7).** POST `/api/lab/experiments/validate` accepts the
experiment spec and returns `estimate` with run counts by lane, paidRuns, minCostUsd, costUsd
and maxCostUsd. For each paid variant, ChatRepo.recentLabCosts takes the last 20 positive
measured charges from the owner's passed or failed runs with the same provider, configured
model, assistant mode and shared mode ID. Token-derived costs marked costEstimated are excluded.
The minimum, median and maximum per run include billed cache costs. `lab/estimate.ts` sums
these across tasks and repeats. Missing groups use the previous three token scenarios times
eight, including system/context, task history, extra instructions and output allowances.
Unknown paid aliases use the opus-4 fallback rate. Local runs remain free. The estimate
returns basis=history when all paid variants have samples, otherwise basis=formula
(including mixed estimates and local-only series). This range is a forecast. POST `/api/lab/experiments` and the operator start
tool recompute it and require a top-level confirmedBudgetUsd >= maxCostUsd for paid series.
The HTTP response on refusal is 409 budget_not_confirmed with estimate. No experiment
is created. Confirmation is removed before persistence. Local series need no confirmation.
Single-stage replay retains its separate request contract.

Client experiments default to localFirst=true. All local attempts of the same task finish
before its paid variants. Client parallelism is capped at Claude 3, Codex 3 and local 1.
Direct internal starts preserve explicit localParallel overrides and legacy ordering when
localFirst is absent. Each completed paid run adds the turn cost (already adjusted for
session counters by TurnManager), or the token estimate when available. At budgetUsd,
remaining paid runs become skipped with result.reason budget_exhausted. Active runs
may finish above budget. Without budgetUsd there is no spending cutoff.

GET `/api/lab/queue` exposes global busy, limit and cooldownUntil (epoch ms or null)
per lane, with queued runs and active experiment budgets restricted to the caller.
lane_busy includes a blocked machine writer. local_first and account_limit identify
the other waits. Confirmation refusal and budget skips are terminal, outside the queue.
The in-memory scheduler in `lab/runner.ts` suspends a lane across all starts including
replays on limit_reached or provider quota errors (VC_LAB_COOLDOWN_MS, default 900000).
A timer resumes queued work without retrying the failed run. Other lanes continue.

**Studio learning evidence.** GET `/api/studio/learning/:conversationId/:turnId/:attempt/sources`
projects the retained attempt snapshot into a short answer extract and its input lineage.
File IDs and hashes, tool stage IDs and result hashes, observed web origins, knowledge
revision, history hash and model stage stay attached. URLs in clipped tool arguments
or results may be incomplete. The extract is always reference data. Neither endpoint
writes drafts, grants, capabilities or system instructions.

GET on the same path ending in `/review` adds a decision and the lab criteria with
their individual outcomes. A logged action requires confirmed claims linked to completed
tool results in the attempt. A lab task can independently confirm an answer through a
positive `contains` check specified before the run and rechecked against the saved answer.
Missing or negative claim verdicts, empty answers, incomplete evidence, rehearsals and
conflicting checks keep the candidate pending. A confirmed result does not publish a skill.
Both routes check conversation ownership, tenant and project access before reading evidence.
Inaccessible or expired attempts return 404. The snapshot and lab run are the backing
records. Reading them starts no turn and incurs no model cost.

**Studio item catalog.** Authenticated GET `/api/studio/items` returns
`{ items, total, page, pageSize }`. Query fields are `q` (name, description,
body), `type`, `source`, `owner`, `scope`, `editable`, `mode`, `sort`
(name, type, source, createdAt, updatedAt), `order` (asc/desc), `page`
(one-based), and `pageSize` (default 50, maximum 200). Pass an assistant mode
or an accessible shared mode ID to select the operation surface. Encode the
entire catalog ID as one path component for GET `/api/studio/items/:id`.
The shared contract lives in `packages/shared/src/studioItems.ts`.

`studio/itemSources.ts` checks the active viewer, mode grants, operator
authority and project membership before search, counting or graph traversal.
Builtin text records require admin access. Hidden and missing IDs return
the same 404. Keys use escaped source identifiers, independent of titles,
versions and sort order. Detail includes links, version metadata and the
caller's rolling 30-day work counters when the mapping is unambiguous.
Context blocks are group definitions, without conversation payloads.

`studio/itemTools.ts` combines registration defaults, account capabilities,
machine policies, mode restrictions and lab effect classes. CLI discovery
projects only the server name and connection state. CLI status alone does
not supply tool definitions. Core observes existing turn tools/list calls
without issuing new grants. Sanitized metadata is process-local (256 entries),
scoped by user, tenant, mode and project. Recheck membership on read.
A failed discovery preserves known operations with available=false.
After five minutes the observed connection state becomes unknown.
After restart dynamic definitions require another observed catalog.
Keep offline shapes in `studio/itemSchemas.ts` aligned with registrations.

**Turn context quality.** Owner-only GET `/api/conversations/:id/turns/:turnId/context-quality`
uses ChatRepo.turnStages and retained attempt and stage snapshots. A missing turn or
another owner's conversation returns 404. Each model stage contributes its normalized
uncached input, cache reads and writes, and output. Codex already subtracts reads in
codexTurnUsage. ContextCalls keeps numeric deltas from cumulative Claude usage and
individual Make child calls in the attempt snapshot. When no breakdown is available,
`basis: stage` counts one recorded stage and uses the latest contextInputTokens for
window occupancy when available. Model window and reserve exclude output.
The task sums spend across attempts. It adds already differenced costs once per
attempt and returns null with missing_baseline or provider_not_reported if incomplete.

Block sizes use original UTF-8 byte ranges and one estimated token per four bytes,
rounded up. History is separate in perCall and uses the retained message count
excluding the current message. Shares are fractions. Unattributed is the nonnegative
remainder. Task composition includes history, counts matching content once and
reports repeatedEstimatedTokens across all appearances alongside uniqueEstimatedTokens.
The response omits text, titles and hashes. Expired snapshots limit attribution.
Recommendations use Studio item IDs and the owner's 30-day counters in the same
work or lab scope. They flag blocks above 10% of input with zero recorded invocations,
history above 40% of the window (history group ID), and duplicate content within
one call. Reuse across calls alone never triggers a duplicate suggestion.

**Studio knowledge and experience.** Core exposes the contract in
`packages/shared/src/studioLearning.ts`. POST `/api/studio/knowledge/search`
searches current revisions. Supply `projectId` to include one project and
`task` to select enabled defaults by goal and all condition phrases.
`explicitKeys` and explicit key assignments override defaults. GET
`/api/studio/knowledge/:id` returns history with the same project context.
POST `/api/studio/knowledge` appends a revision with `expectedVersion` (zero
for creation). A stale writer receives 409. Personal entries belong to the
requester. Project readers must be active members and writers must be owners.
Only admins publish system entries. POST `/api/studio/knowledge/:id/transfer`
copies the owner's selected current personal revision into a writable scope,
keeping earlier history private. KbRepo scopes the SQL before search and
rechecks membership without a result cache. Inaccessible resources return 404.
The append-only `studio_knowledge` records stay outside the general KB index.

`VC_STUDIO_KNOWLEDGE=1` enables up to five optional defaults in automatic
workspace context, excluding delegation, replay, assistant context and Lab
isolation. Defaults do not change capabilities. The snapshot knowledge
revision includes the selected data. Automatic use is off by default.

GET `/api/studio/experience/:conversationId` projects the owner's persisted
turn stages into counts and examples per turn and attempt. The journal's
unique stage key deduplicates delivery. Project conversations require active
membership. A confirmed model claim needs a completed tool in that attempt.
A passed Lab run with an independent check can verify its final attempt
in a single-turn conversation. Failures and unconfirmed claims veto success.
POST `/api/studio/experience/corrections` links a later published user
message in that conversation through `studio_corrections`. Retry links,
stage IDs and correction IDs point back to evidence without copying message
bodies. `VC_STUDIO_ANALYSIS_CASES` limits candidate references per report
(default zero, maximum 100). Corrections and failures come first. Selection
itself never calls a model.

**Studio skill proposals and moderation (11.3–11.5).** The contract is in
`packages/shared/src/studioLearning.ts`. Under `/api/studio/skills`, POST
`/preview` renders a method from controlled terms only. The owner maps a
personal knowledge revision to these steps. No original text, files, source
labels or conversation IDs are interpolated. POST at the root records an
observation or uses an owned, finished, project-free Lab experiment with this
exact text as each variant's extra instructions. Use fresh tasks without
history and positive literal checks. Rehearsals and stage replays are excluded.
GET `/mine` lists private proposals and submission states. GET `/:id/history`
includes source revisions. Matching ignores titles, normalizes sets, preserves
step order, deduplicates runs and counts distinct successful prompts. Conflicting
results trigger synchronous cross-checks against the other task's literal
controls and block submission. Raw answers stay in Lab.

POST `/:id/submit` requires the current candidate version, exact preview,
everyone audience, explicit consent and material rights. The separate
`aggregates` permission controls common-method suggestions and routing.
`VC_STUDIO_SKILL_TENANTS` lists comma-separated tenant IDs allowed to share
and receive skills. The empty default disables sharing. The review is a
separate record. GET `/admin`, GET `/admin/:id/history` and POST `/admin/:id`
are admin-only. Another user must verify with their own Lab experiment on at
least two new prompts across a weak and a non-weak resolved model.
`VC_STUDIO_WEAK_MODELS` lists exact comma-separated weak model names, empty
by default. All controls must pass. Publishing is a separate manual action.
Neither frequency nor an owner assertion can confirm a method.

GET `/library` projects only published method fields. POST `/recommendations`
ranks eligible methods by applicability, quality, coverage and mean cost.
A moderator's dependency revision change marks the entry stale and changes
the required Lab instructions. Rollback appends a copy of a verified version.
The KB repository stores private and moderation revisions in `studio_skills`
with optimistic version checks. No worker or automatic turn behavior is added.


**Studio item trust.** The catalog wildcard delegates `GET /api/studio/items/:id/trust`
to `routes/studioTrust.ts` after authentication. The same catalog and optional
`mode` guard both GET and PUT. Hidden items return 404. Choose `environment=work`
(default) or `lab`. Only live, finished turn snapshots containing the current
item hash in the sent manifest count. Mode capabilities also require the same
mode and a snapshot since its last update. Builtin texts require the same
revision. Personal instructions use the current text hash. Unmapped cards
report `supported: false`. Expired evidence and stage replays are excluded.

The personal report covers the caller. For mode capabilities, PUT with
`{version, enabled}` controls inclusion of the caller's retained evidence in
community statistics. Consent defaults off and is keyed in app_config by
tenant, item, version, content hash, environment and user. Recheck active
mode access and tenant membership before reading contributors' attempts.
Return null below three participating users. Token savings also require three
measured users in community results. Suppress each context separately before
listing reports. No prompts, user names or project IDs are returned.

Trust is scoped to the current item version, work/lab, task, provider, resolved
model and Core version. Work uses the assistant mode and sorted action classes.
Make preview tools, UI tests and Make browser evidence select `make-preview`
before order tools can select `make-order`. Unclassified Make stays separate.
Lab uses a digest of the saved task. A change to the packed tool schema hash,
block order revision or knowledge revision starts a new evidence window.
`StudioFreshnessService.trustBaseline` checks mode or builtin dependencies
without enqueuing work. Failed checks and stale dependencies block promotion.

Two consecutive unsuccessful final turns suspend promotion even above 95%.
A later confirmed turn from outside the failing users clears this suspension
in the same context. Normal thresholds still apply. The report offers an
independent check for fewer than three confirmed users. All of this is
computed from retained evidence on read.

`studio/confirmations.ts` takes the last attempt per user and turn. A correction
is a success after a failed attempt. Work requires confirmed action claims
linked to completed tool stages. Lab requires a passed independent check
beyond claim checking. Failed or unconfirmed claims veto both. Savings use
matched laboratory runs with the item off minus on, including cached input.
`studio/trustLevels.ts` requires 1/3/5/10 distinct successful users within
90/60/30/14 days respectively and success rates of 60/75/85/95 percent for
personal/project/verified/recommended. Otherwise the baseline is experimental.
Scores are computed on read and never update grants or publication scope.
The `excluded` counters distinguish duplicate attempts or normalized input hashes,
related turns in one conversation and synthetic runs. Each work series contributes
at most one success and one failure per user. Lab measurements remain visible
in personal reports but cannot confer trust. The endpoint never returns the hashes.

**Studio quarantine.** Admins use GET/POST `/api/studio/items/:id/safety`
for accessible shared modes, their instructions, skills and scenarios, and builtin
texts. POST accepts the current catalog version and one action from
`StudioSafetyAction`. A moderator can quarantine immediately or attach an owned
failed attempt. Core keeps the failure category, action classes and input and lab-check digests, without copying
the prompt, answer or conversation ID. The report lists visible affected items,
scenarios, moderator decisions and approved replacement versions. The ledger uses
compare-and-set on `app_config` key `studio.safety.v1`. Changes evict observed
tool catalogs. Scenario execution and queued freshness checks consult restrictions
again, including transitive dependencies.

`VC_STUDIO_QUARANTINE=1` enables ordinary turn enforcement and automatic
quarantine of a shared mode version after three distinct failed inputs (model
errors or failed claims). It defaults off. No worker is started. Isolated lab
runs can exercise a newer version. Verification needs an owned attempt for
the candidate, matching the recorded input when supplied, a confirmed learning
review and valid dependencies. Approval checks the last verification and the
dependency graph again. Failed verification prevents approval. The old version
remains blocked after approval.

**Studio item usage.** `GET /api/studio/usage` accepts epoch milliseconds `from` (inclusive)
and `to` (exclusive) by turn start, defaulting to the last seven days with a maximum
of 31 days for explicit bounds. Bounds override `period`. Named periods `today`, `7d`,
`30d`, `90d`, `all` include the current calendar day in IANA `tz` (default UTC).
Optional filters are `projectId`, `kind` (tool, skill, instruction, scenario,
context) and `scope` (work by default, lab for experiment conversations including replays).
`db/repos/chat.ts` filters conversations by session owner and matches lab_runs by conversation
and experiment owner. The source of a replay stays in its own scope.

`turns.ts` writes effective configuration identifiers to the assembly stage in
`turn_stages.attached_item_ids_json`. No event table is needed. The response includes
`totalTurns`, `coverage` (fraction with a model snapshot at capture), `attachedCoverage`
(fraction with recorded configuration) and `items`. Both fractions are zero for an
empty period and independent of the item filter. Historical missing configuration
is never reconstructed from today's conversation settings.

`turnStages.ts` waits for pending stage and snapshot writes at close. The callback in
`turns.ts` calls ChatRepo.captureStudioUsage, including for laboratory conversations.
The repository replaces one compact summary per owner and turn in `studio_usage_turns`
and rebuilds the affected UTC day in `studio_usage_daily` within one transaction.
The empty item key stores total, covered and configured turn counts and the spend
of each turn exactly once. Item rows store counters, sums and observation counts. No prompt, response or tool arguments are archived.
Startup and owner-scoped reads recover missing summaries from available stages.
Snapshot expiry cannot reconstruct previously lost manifests.

`studioUsageDaily.ts` combines complete UTC days with turn summaries for partial dates.
Other zones use the original turn timestamps. Both coverage ratios use summed counts.
`avgPerDay` divides invocations by tracked calendar days. `previous` and `change` are null
for all time or before tracking began. A zero baseline yields null for that change.
`itemId` requests a dense `series` with null counters before tracking and zeros during
inactivity. Tracking starts with the first turn in the selected owner, scope and project.

`studioUsage.ts` deduplicates stage deliveries by turn, stage and attempt. Attached and
sent count distinct turns per item. Sent uses live model block itemIds and advertised tools.
Each transmission, including a retry, splits its bytes between distinct members by
UTF-8 weight (equal portions for legacy blocks without weights). Blocks without ids
use `_unattributed`. A tool list contributes no block bytes. Tool stages supply invocation, completed
and error counts. Generic Skill calls resolve to a configured identifier only while the
protected argument is available. Replay manifests preserve byte offsets in the rebuilt
UTF-8 request and never enable the original tools.

`studioUsageMetrics.ts` uses final turn metadata and falls back to recorded model stages.
A completed model turn with no failed or unconfirmed claims contributes one success.
Per-item input, output, duration and spend describe whole participating turns. Never sum
these across items. Use `totals` for the period. Actual recorded costs and estimates
from shared pricing are separate. Missing prices yield null. A stopped turn can receive
its cost later. The same checkpoint updates its UTC rollup without recounting the turn.
Model stages persist nullable cache_read_tokens and cache_creation_tokens. The report
keeps uncached `inputTokens`, `cacheReadTokens` and `cacheCreationTokens` separate in
`totals`. The item share `sentTokensEstimate` uses their sum times the fraction of
request bytes, rounded down. A provider may report only one cache counter. Explicit
zero counts as measured. With neither cache counter or unknown uncached input,
the share is floor(sentBytes / 4) and `estimatedFromBytes` marks rows with such
contributions across the period. Byte estimates never enter totals or pricing.
Backfill upgrades older summaries using saved item bytes even after snapshot expiry.
Missing manifests cannot supply missing shares.
`sort` accepts demand (default), quality, cost, problems, rare, idle and savings.
Shared USAGE_THRESHOLDS controls failure, rarity and recheck signals. Recheck uses
the latest send or invocation across the owner's scope and project, or first attachment
when never used. Potential savings are estimates for idle and sent-but-never-invoked items.

`studioUsageSavings.ts` compares passed or failed checks with completed runs in the
selected period, using the newest matching owned experiment. Task, attempt, replay
source, provider, model, mode, target, instructions and capabilities must match.
Only one disabled item may differ. The result gives mean signed input-token differences
(including cache reads), observed USD differences and the number of paired runs.
Estimated costs cannot confirm USD savings. No pair yields null.

GET `/api/conversations/:id/turns/:turnId/stages/:stageId/comparison` returns
`{ original, replays, ranking }` for a model stage. The conversation owner must also own each
returned experiment. The original comes from turn stages and comparison does not require
a retained snapshot. By default all replays are shown against the latest source attempt.
Use `?attempt=N` to select an earlier original and its replays. Only terminal replays of the
selected input enter the ranked ID list. Changing both model and capabilities makes a row
incomparable. On admission, a draft rendering the identical system and prompt is normalized
to the original configuration. Historical drafts are identified from the stored variant.

`compareStageReplays` in `lab/stageReplay.ts` requires a passed run, successful checks and
a verdict of `none` or `confirmed`. A terminal failure on the same input is a regression
when the original completed with one of those verdicts. `costUsd` is the run charge and
`totalCostUsd` sums known charges including errors across experiments for the source attempt,
requested provider, model and configuration. No known charge yields null. The shared
`compareLabScores` orders by successes, then lower total cost and shorter time.
`analyzeLabRuns` adds `comparisons` with variant and baseline IDs, difference
(`none`, `model`, `capabilities`, `both`), capabilitiesChanged and comparable.

The optional task check `{ kind: 'claims' }` uses the current model response only. In
`turnStages.ts`, pending tools first receive `missing_result`. Then `actionClaims.ts` matches
Russian and English past-tense verbs against tool names and protected tool arguments in the same
turn. This is a heuristic, not independent verification of external effects. A named file or ID
requires an argument match. The model row stores `claim_check` and `claims_json`, exposed as
`claimCheck` and `claims` by GET stages. Older rows omit both. The runner receives the verdict
before the reply is saved, independently of asynchronous stage writes. Only `none` and `confirmed`
pass the check. `failed` takes precedence over `unconfirmed`, and an unavailable verdict fails
with detail `missing`. See `result.claimCheck` and `result.checks` on the run.

**Conversation tasks (SISL-1013, 9.5).** `POST /api/lab/tasks/from-conversation` accepts
`{ conversationId, messageId }` and returns a draft `LabTask` with empty checks. The authenticated
owner's published messages are read in history order. A missing or foreign message returns 404.
The selected message must be a nonempty user request. A request exceeding 20,000 characters
after `redact()` returns 400. The history contains only earlier nonempty user and AI texts,
redacted before keeping the last 30 messages and the last 4,000 characters per message.
`truncated` records clipping at import. No tool activity or attachments are copied.

Each variant writes the same history as separate messages in its own run conversation before
storing the current prompt. As in a normal cold chat, `prompt/coldStart.ts` renders these rows
into a single role-labelled string for the model transport. The request snapshot and usage
accounting use the regular turn path. `historyMessages` in the run result excludes the current
request, notices and attachments and reflects the messages retained after the cold prompt budget.
`historyTruncated` includes import clipping and dropped history rows. These fields are optional
for older results and stage replays. The claims check uses the final answer and tool activity
of the current turn only.

`lab/runner.ts` runs experiments on the server: the same tasks on several variants, where a variant is a provider, a
model, an assistant mode, an optional machine, context items turned off (`disabledContext`) and optional
`extraInstructions` put before the task. Every run is an ordinary conversation turn in its own conversation
(`Лаборатория · <experiment> · <task> · <variant>`), so the full log of a run is that conversation; a finished run
conversation moves to the archive, or is deleted with `keepConversations: false`.

To run a multi-turn task, callers put earlier exchanges in the task's optional `history`, in chronological order,
and keep the request being tested in `prompt`. The bounds and roles are owned by `LabTask`/`LAB_LIMITS` in
`packages/shared/src/lab.ts` and enforced by `routes/lab.ts`: at most 30 non-empty `user`/`ai` messages, each at
most 4000 characters; omission and an empty array retain the old single-message behavior. The runner stores
history in order as `u0` and `ai` in each run conversation, then stores the current task as a user message and
passes its id to `turns.start`. The ordinary cold-start path in `turns.ts` includes the seeded history, puts the
rules after it, and applies `currentMessageTail` immediately before the current request. A turn without a stored
current message has no prompt. Checks and the saved `result.answer` concern only the newly generated reply,
while the run log exposes the seeded messages as conversation history.

Lanes limit concurrent runs per model family across all experiments. Defaults are Claude 3, Codex 3 and Gemma 1
(including `-direct` models). Core settings `VC_LAB_CLAUDE_PARALLEL`, `VC_LAB_CODEX_PARALLEL` and
`VC_LAB_GEMMA_PARALLEL` override these defaults. An explicit Gemma setting caps the experiment's
`localParallel`. Named targets share `VC_LAB_MACHINE_PARALLEL` slots per machine across lanes (default one).
Writing tasks still serialize with other writers on the same target. Untargeted local runs share the local lane.

Paid starts reserve the expected per-task and variant price from `estimateLab` against `budgetUsd`. While other
runs hold the balance, the queue reports `budget_reserved`. Actual charges release reservations. A balance below
the quote even without reservations skips the run with `budget_exhausted`. Local runs are free. The server
requeues an infrastructure error once in a new sandbox with the same repetition number and `result.retryOf`,
subject to budget, cancellation and lane cooldown. Account limits pause the lane before the retry.

`GET /api/lab/runs` reads the caller's runs from `lab_runs` and `lab_experiments`, newest enqueue time first,
with an ID tie breaker. Filters are `experimentId`, `status`, `lane` and inclusive enqueue times `from` and `to`
(epoch milliseconds or ISO timestamps with offset). The response contains `runs`, `total`, `page` (one-based)
and `pageSize` (default 50, maximum 600). Only live wait reasons come from the scheduler. The original runs
use experiment creation time, retries store their own enqueue time. Terminal outcomes are `solved`,
`failed_solution`, `infrastructure`, `cancelled` and `skipped`. Pending outcomes are null.
Experiment `quality` and per-variant summaries report infrastructure separately. Only solved and failed
solutions count toward `evaluated` and `solvedRate` (null without answers). Context and instruction comparisons
use matched tasks and repetitions with answers on both sides.

A run ends when the reply is saved with its duration; at the task deadline (`timeoutSeconds`, default 300) the turn is
cancelled and the run is an error. Experiments left running by a restart are closed by `recover()` at start.

A run records the status (`passed`/`failed` by the task checks, `error`, `cancelled`), duration, cost (the provider's
figure, otherwise an estimate from tokens marked `costEstimated`), tokens, the resolved model, the answer and the tool
calls. Tool calls come from `messageServiceData`, not from the history row. Checks (`runLabChecks` in
`packages/shared/src/lab.ts`) compare the answer (`contains`, `not_contains`, `regex`) and the tool calls
(`tools_called`, `tools_ordered`, `tools_forbidden`, `max_tool_calls`); tool names are compared without the
`mcp__server__` or `server:` prefix. `summarizeLabRuns` ranks variants by solved rate, then cost, then time.

Routes (`routes/lab.ts`): `POST /api/lab/experiments` starts an experiment, `GET /api/lab/experiments` lists the
caller's experiments, `GET /api/lab/experiments/:id` returns runs and the ranking, `POST …/:id/cancel` stops it, and
`GET …/:id/runs/:runId/log` returns every message of the run with its tool activity. An experiment belongs to the
user who started it and spends that user's model budget. Operator variants need an administrator and a project and
default to the production machine (`VC_OPERATOR_PROD_AGENT_ID`); other variants default to no machine. Tables
`lab_experiments` and `lab_runs` belong to the chat domain.

#### Replaying a model stage (8.2)

`routes/lab.ts` registers POST `/api/conversations/:id/turns/:turnId/stages/:stageId/replay` and GET
`…/replays`. Both require the conversation owner. POST selects the highest attempt unless a positive
`?attempt=` is supplied. Optional fields are `provider`, `model` and `draft` (the laboratory capabilities
format). A rejected source returns 409 with `code` equal to `not_model`, `expired`, `redacted`,
`truncated` or `missing` (including incomplete or composite inputs). TTL cleanup retains the expired
deadline on the stage so a removed payload can still be distinguished from eviction.

The experiment has one chat variant, rehearsal enabled, no project or machine, and uses the existing
laboratory lanes. The four source columns on `lab_runs` identify the original attempt independently
of the run conversation. The runner reads the snapshot again after lane admission. The persisted
task uses a placeholder. `lab/stageReplay.ts` binds the prepared input to the run conversation and
message until completion. Without a draft the two strings are unchanged. Drafts render the original
scenario and skill selection through `capabilityInstructions` and replace mode blocks at UTF-8 byte
offsets. `turns.ts` sends a fresh text-only request with execution disabled and no MCP endpoints.
GET returns the run results and the owner's laboratory log URLs.

#### Acceptance metrics

`GET /api/lab/experiments/:id/acceptance` returns the experiment ID, configured models,
creation date (Unix milliseconds), specHash, localShare and costPerSolvedTask. An owner
can read their own experiments and an administrator can read all. Inaccessible IDs return
404. `GET /api/lab/acceptance/history?specHash=…` returns `{ history }` in ascending creation
order under the same access rules. Unlike `listLabExperiments`, which defaults to 50 rows and
caps a requested limit at 200, the acceptance repository reads every accessible experiment in
chronological pages of 50; the route retains only experiments whose computed `specHash` matches.
The lowercase SHA-256 digest covers the saved tasks sorted by ID with recursively sorted object
keys, including checks and history. Variants and repeat counts are outside the digest.

Shared counts each task ID once. A passed Gemma-lane attempt (including `-direct`) counts
as local unless the resolved model leaves that lane. Independent paid comparisons do
not undo a local pass. Tasks without runs still count in the denominator. Cost includes
every run, even errors, skips and repeats, divided by distinct tasks passing on any lane.
A missing price makes the total and average null (`incomplete_cost`). Zero solved tasks
take precedence (`no_successes`), retaining the total when known.

#### Status probes of the operator

`runner_status` and `local_models` are read tools with a fixed command each: the first reads every
`llm-runner-*` container of the runner machine (image version, health, `control.mjs health` with the
Claude and Codex sign-in state and active runs), the second reads Ollama `/api/tags` and `/api/ps`
on the machine of local models. The machine is `VC_OPERATOR_RUNNER_AGENT_ID` /
`VC_OPERATOR_MODELS_AGENT_ID`, otherwise the usable machine named like `llm-runner` / `m5`.
`machine_stands` reports `coreVersion` and `coreCommit` of each running stand. They exist because
weaker models did not find these facts with shell commands (2026-12-24 laboratory runs).

#### Laboratory tools of the operator

The operator mode starts and reads experiments itself: `lab_experiment_start` (`act`, takes the same
spec as `POST /api/lab/experiments` and passes the same checks through `checkLabSpec`) and
`lab_experiment_status` (`read`; without `experimentId` it reports the newest experiment of the
user: run counts, ranking, analysis and the runs that did not pass with the missed checks). Inside a
rehearsal run `lab_experiment_start` is answered as accepted like every other `act` tool, so an
experiment cannot start experiments.

#### Laboratory rehearsal (репетиция, `rehearsal: true`)

The Laboratory runner creates a private temporary directory per started run, including stage
replays. `lab/effects.ts` replaces MCP endpoints with revocable per-run grants on `/mcp/lab`.
The original endpoint and owner credentials stay on Core. The gateway forwards discovery and
allowlisted reads to the original endpoint. Only KB operator names use the shared operator
policy. Other names use a closed table keyed by endpoint; the board table lists the real tool names of the Kanban MCP
(`kanban_board`, `kanban_search_tasks`, `kanban_operator_queue`, `kanban_run_get`, `task_comments` and the other reads), so a rehearsal
reads the live board and only stubs its changes. Unknown calls, transfers and changes to working data remain external.
Only a non-rehearsal, non-replay variant with its own explicit `execTarget` agent ID
(other than `none`) can dispatch machine commands. The operator default never grants access.
The gateway pins KB `operator_machine_exec` to this ID and requires the original remote
`bash` endpoint's agent to match it. Conflicting machine overrides are blocked.
These commands use normal machine permissions and can affect real files outside the temporary
directory. `isolation.allowedEffects` records allowed dispatches as { tool, effect: 'machine', count }
before forwarding, independent of the command outcome. Older records can omit this field.
For blocked calls normal laboratory runs return a tool error. A rehearsal returns the accepted result from
`lab/rehearsal.ts` and records simulated calls for checks. The downstream operator, Kanban and
machine guards remain in place. Ordinary non-laboratory turns do not use these grants.

`turns.ts` disables native execution and session reuse. A model stage replay remains text-only,
including after draft edits. `ChatRepo.replaySnapshot` checks the owner again when a lane opens.
A blocked call or an allowed machine command prevents automatic recovery before activity arrives. The remote read, literal
single-file grep, write and edit adapters operate inside `lab/sandbox.ts` and reject paths outside
the private tree. Stop revokes grants and signals TurnManager cancellation. Removal is immediate
on cancellation or error. Successful completion defaults to immediate removal and supports
`VC_LAB_SANDBOX_RETENTION_MS` via an in-process timer. The timer does not survive process exit.
The optional `result.isolation` in lab_runs.result_json includes sandbox, blockedEffects
(tool, effect, count) and cleaned. Replay history and comparison project it for new records.
The run log and saved result use the operator redactor. Regex checks use case-insensitive
JavaScript patterns and invalid patterns are rejected when creating the experiment.

## Operator tools over REST and machine tools (2026-12-23)

`operator/operatorApi.ts` exposes the operator tools to API clients with the same registrations, guard and journal as
the MCP tools: `GET /api/projects/:projectId/operator/tools` lists them with their level, and
`POST /api/projects/:projectId/operator/tools/:name` with `{arguments, conversationId?}` runs one. The caller is an
active administrator who owns the project; `conversationId` names an operator conversation of the caller in that
project for tools that act on a conversation.

The operator has full access by default: `confirm` level tools run at once and are journaled. One-time confirmation
codes apply only with `VC_OPERATOR_CONFIRMATIONS=1` (`requireConfirmations`); REST calls never ask for a code.

Machine tools: `operator_machines` lists the machines the user may use in the project — the user's own machines,
shared to the project or not, and machines shared to the project — with `online`, `current` (the conversation
machine), `production`, `taskDefault` (the user's project default machine, where their new Kanban tasks start; live worker load comes from Kanban `machines_load`), `releaseMachine` and
the project path. `operator_machine_select` sets the conversation machine; the running turn keeps its machine, so the
change applies from the next turn. `operator_machine_exec` runs a shell command on a named machine, on the
conversation machine, or on the production machine when the conversation has none; it needs write access to the
machine, returns the last 20000 characters of output and hides values that look like credentials.

`prod_db_select` runs one arbitrary `SELECT` (or `WITH … SELECT`) on the production database: Core rejects anything
else and a statement with `;` or `\`, sends the text base64-encoded to `prod-ops.sh select`, and the script wraps it in
`select * from (…) limit 200` inside a session with `default_transaction_read_only=on` and a 15 s statement timeout;
the output is redacted like the logs. The script on the production host is installed by hand
(`/usr/local/lib/voicechat/prod-ops.sh`), so a new subcommand needs that file updated there.

2026-12-23, operator instruction after the first laboratory runs: a simple read question takes one tool
and an answer (terra and sol called `operator_notes`, `prod_status`, `release_list`, `repo_changes` before
every answer); the three status tools are for releases and general state only; `operator_notes` is read
before changing actions. A new line describes machines: `operator_machines` flags, `operator_machine_exec`
with `agentId` for any machine, `operator_machine_select` for the conversation machine. The ban on arbitrary
commands on the production host is replaced by “`prod_*` first, `operator_machine_exec` when they are not
enough”, as the owner gave the operator full access.

Laboratory, second stage (2026-12-23): `GET /api/lab/experiments/:id` also returns `analysis`
(`analyzeLabRuns` in `packages/shared/src/lab.ts`). Variants of one model (same provider, model, mode,
machine) are compared with their baseline, the variant with nothing turned off and no extra text:
`ablation` says whether the items of `disabledContext` were `needed`, `not_needed` or `harmful` and how
many request tokens and milliseconds they cost; `transfer` says whether `extraInstructions` helped and on
which tasks. Baselines of different models are compared with the best one (`referenceId`): `gaps` lists
the tasks a weaker model failed with the tools it missed and the tools it called instead.

## Stand command transport (2026-12-24)

`standCommand` (`apps/server/src/kb/standAgent.ts`) sends the discovery program to the agent as one
line: the program deflated in base64 inside backticks, the request in base64 as an argument. The
Windows agent hands commands to Git Bash through `cmd`, whose command line is limited to 8191
characters; the earlier quoted 9 KB program arrived cut off (`unexpected EOF while looking for
matching quote`) and `machine_stands` answered `stand_agent_failed`. Keep the command under 7000
characters (a test guards it). The program finds stands under `~/.sislexa`; the minimal dev stand
(`public:dev`, any `--workspace`, PC `F:\ChatAI`) is listed as `minimal` from the record its
launcher leaves in `~/.sislexa/run/minimal-stand.json` (`recordDevStand` in
`scripts/public-build.mjs`). It has no `run.sh`, so `stand_control` answers `stand_launcher_missing`.
Its health has `version: null` (no release); `coreVersion` and `coreCommit` then come from the
`application` block of `/api/health`.

## Runner status summary (2026-12-24)

`runner_status` answers with `summary` before the table of containers: versions per container,
`loginMissing` (container and provider) and `conclusion` in words. A local model reading the bare
table named the wrong containers as not logged in; asked about «OAuth session expired» it searched
the knowledge base 23 times instead of calling the tool. The operator instructions now send such
errors to `runner_status` first.

## Laboratory variant under a shared mode (2026-12-24)

A variant may carry `sharedModeId`. The run then uses that mode: its assistant mode (the value of
`assistantMode` in the spec is replaced at creation), its switched-off context together with the
variant's own, and its instructions, which the turn reads through the conversation's shared mode.
Creation answers `shared_mode_not_available` when the mode does not exist or is not granted to the
user, and `shared_mode_not_supported` for a mode outside chat, workspace and operator; the runner
checks the grant again when the run starts.

## Operator conversation without operator tools (2026-12-24)

Operator tools are offered only when the conversation has a project and the user may run the mode
there (`operatorContext`). A conversation in operator mode that fails this check used to keep the full
operator instruction with no tools behind it: on production a regular user with the shared mode, in a
conversation without a project, asked for the Core version and the model answered from an old KB note.
`operatorUnavailableReason` mirrors the check and names the reason; the turn and the context inspector
then send `operatorUnavailableInstruction` instead of `OPERATOR_INSTRUCTIONS`: say that the tools are
unavailable and why, do not answer about production from the KB, open the conversation in a project.

## Minimal build scenario fixes (2026-12-24)

- Machine creation needs the `machines.use` capability: Identity's route policy covers `/api/agents*`, and the Core
  account-access hook checks `POST /api/login-application/enrollments`, the second way to create a machine.
- `chat_image_generate` draws from `prompt` only (a text-only model call that returns an SVG, rasterised by Core); it never
  sees conversation files. To change an attached image the chat model opens it with `chat_files_read` and passes a complete
  description of the new picture; the tool description and `chatFilesPrompt` say so. A rejected drawing is logged
  (`[chat-image] answer without a supported SVG`) and asked for once more.
- `splitChatTitle` removes a `<chat-title>` line that follows an announcement of a tool call, not only a leading one.

## Changing a conversation picture (2026-12-24)

`chat_image_generate` accepts `source`, the `storage:` path of a conversation picture. `writeChatFile` reads it with the
rights of the turn, re-encodes it to PNG (at most 2048 px; the result takes this size unless `size` is given) and makes
a reduced JPEG with `chatInputImages`. `llmImageStudioGenerator` sends that JPEG as a visual input of the tool-free
drawing run and asks for an SVG in which the original is placed by the single element `<image href="source" …/>`; Core
validates the rest of the SVG as before, substitutes the PNG for the placeholder and rasterises. So frames, captions,
marks and crops keep the original pixels; a request to repaint what is inside a photo ends in a redrawn picture, because
the model API returns text only. The run needs a runner that announces `capabilities.inputImages` (llm-runner 0.3.26
passes pictures to `codex exec --image`); otherwise the tool answers `input_images_unsupported`.

## Operator instruction: cards and Core UI release (2026-12-24)

Laboratory rehearsal on the local model qwen-3.6 (three repeats per task): with the two added lines of
`OPERATOR_INSTRUCTIONS` — create the card at once without studying code or KB, and release Core UI with a single
`package_release` — 6 of 6 tasks passed in 28 s on average against 3 of 6 in 46 s without them.

## Operator: release and deploy in one call (2026-12-24)

`release_ship` (level `confirm`) starts a chain that Core runs itself: optional Core UI release (`coreUi: true`,
`summary`) → release train from dev (`applications`, `["core"]` by default) → deploy of the ready release created after
the start → wait until Core health reports that version. Each step is journaled under its own tool name
(`package_release`, `release_train_start`, `release_deploy`), so `release_train_status` and the build machine default
keep working. `release_ship_status` (read) reports `stage`: `core-ui`, `building`, `deploying`, `done`, `failed`.
The chain state is in memory, one per project. The deploy restarts Core, so afterwards the status is derived from the
last `release_ship` journal entry and the release list: `done` when a release created after it is the live version,
otherwise `interrupted` with the release to deploy by hand. Reason: in the laboratory the local model qwen-3.6 passed
the five-tool chain 2 of 6 times, while sol and terra passed 6 of 6.

`site_release` (confirm) updates sislexa.by to the Core version of production; `site_release_status` (read) reports
`state` with both versions. The build machine runs `~/.sislexa/bin/sislexa-by-update`, installed from
`scripts/operator/site-update.py`: it builds the production commit, pushes it to the private registry, switches the
site through its agent and returns the previous version when the new one is not healthy.

The site keeps its files in the production storage service on machine m6, on the disk `sislexa.by`
(`deploy/public/compose.storage-external.yml`): people see all their disks in the storage UI and share one quota.

Agent update: `updatesItself` in `routes/agents.ts` sends Windows agents older than 0.34.1 through the installer,
because they download a new version but never switch to it; newer ones replace themselves on `agent.update`.


## Mode capabilities: instructions, skills, scenarios, dispatcher (2026-12-25)

**Studio cart stages.** POST `/api/studio/stages/add-to-cart` accepts structured evidence
(`packages/shared/src/studioCart.ts`). The endpoint itself identifies the action. Supply the
explicit goal, current task, recent dialogue, page, mode and product selection separately.
Make alone never requests an edit. Conflicting evidence returns a question and no stages.
The plan uses authorized catalog IDs, mode block order and dispatcher rechecks per stage.
A plan does not establish that the product exists. Execution requires a UUID operationId
and an injected BuildOptions.studioCart provider (disabled by default). Providers must
authorize account and surface, bind retries to the same operation and report unknown
products as null. Project edits require explicit intent, project ownership and Make access.
Only the sandbox is exercised after an edit. The executor checks a one-unit delta and has
no checkout operation. This route does not participate in chat prompt assembly.

### Native AI Studio cart acceptance 2

When the selected shared mode has a release journal, cart planning uses the assigned current or historical revision and returns its version in `releaseVersion`. The route reserves the operation UUID in the same release journal before calling the external cart provider, so retrying the UUID fails before repeating the operation. After rollback, fresh operations plan against the restored revision. Historical content comes from `studioModeHistory`, but execution always uses current grants; incompatible history is rejected. The integration is in [`routes/studioCart.ts`](../../apps/server/src/routes/studioCart.ts) and [`studio/releases.ts`](../../apps/server/src/studio/releases.ts).

### Studio shared-mode change management

[`studio/releases.ts`](../../apps/server/src/studio/releases.ts) stores one plan, assignment journal, result set, and stop journal per mode under a `studio.release.v1.*` app-config key. Every assignment and transition uses `SettingsRepo.compareStudioExperiment`, re-reading after a concurrent write. A user's first assignment fixes the candidate, control, or fallback group for the release cycle; expansion opens progressively longer prefixes of the ordered audience only after candidate and control samples both reach the minimum and their mean error rate, duration, and cost stay within the configured increases over control.

An isolation result stops new assignments immediately even below the sample minimum and records the signal time and affected job IDs. Other regressions stop after both samples are sufficient. Rollback serves a compatible previous revision from `studioModeHistory` or closes the action according to the predeclared policy. Historical grants never authorize execution: the current mode's grants replace them. Resume requires a strictly newer revision plus matching passed Lab runs started after the stop, with clean isolation and no blocked effects; success starts a new internal cycle. Release management is authorized in the route `preHandler`, while `/jobs` applies ordinary shared-mode access.

A shared mode may carry `capabilities` (`packages/shared/src/capabilities.ts`), from small to large:

- **instruction** — a rule sent with every turn; `required` ones are never turned off;
- **skill** — knowledge for one kind of work: `when` (one line, always in the prompt) and `text` (loaded on demand);
- **scenario** — a whole task: `when`, `inputs`, ordered `steps`, the `done` criterion, the `skills` it relies on, `tools` and
  `models` (`provider:model` in the order of preference);
- **dispatcher** — `{ enabled, model, fastRouting? }`.

Modes saved earlier have no `capabilities` and behave as before; `instructions` (free text) still joins every turn.

On a direct cold start without a message ID, published messages or a summary, `turns.ts` uses
the incoming segments and attachment labels. An empty history object must not hide the request:
`compileContext` skips instruction blocks (including the selected scenario) for an empty prompt.

Prompt assembly is one function for the turn and the context inspector — `instructionsForMakeTesting`
(`prompt/chatInstructionFilter.ts`) calls `capabilityInstructions`: every instruction, then the chosen scenario and skills in
full, then `mode-catalog` — one line per remaining skill and scenario. The model reads a full text with the tool
`capability_load` (`mcp__kb__capability_load`, registered in `kb/kbMcp.ts` only when the conversation's mode has skills or
scenarios); a scenario comes back together with its skills.

**Dispatch diagnostics (13.13).** The dispatcher stage exposes an optional `decision` through
`GET /api/conversations/:id/turns/:turnId/stages`. SQLite and PostgreSQL use nullable `turn_stages.decision_json`.
Older stages omit this field. `method: model` records the parsed choice, including no selection. Candidate reasons
`model_selected` and `model_not_selected` describe the outcome only. Failed model calls use candidate reason `error`.
Skipped stages carry `no_scenarios`, `disabled_in_mode`, `lab_run`, `follow_up` or `error`. A lab origin only
classifies a skip. It does not disable a dispatcher that would otherwise run.

`prompt/dispatchRanking.ts` counts unique matching lowercase words of three or more letters or digits from
each scenario's `when`. The keyword projection requires one match and resolves ties in catalogue order.
The decision stores request length, matched description words, scenario identifiers, titles, derived tool flags
and outcomes. Request text and free-form model reasons stay out of the decision. Stage snapshots remain separate.

The optional `claude.send.dispatch` object accepts `excludedScenarioIds` and boolean `constraints.previewOnly`
and `constraints.noCodeChanges`. It adds a diagnostic `decision.recalculated` without changing the model choice,
notice, instructions or execution. Preview qualification requires declared preview tools only. Code changes are
inferred from known write tools declared by the scenario and its skills. These hints do not enforce permissions.
There is no parsing of natural-language corrections.

Owner-only `POST /api/conversations/:id/turns/:turnId/dispatch/recheck` takes the same options directly.
It returns `{ original, recalculated }` from stored candidate features and the supplied options without a model call,
catalogue lookup or stage update. Missing or foreign turns return 404, skipped or legacy decisions return 409,
and invalid options return 422.

**Studio routing (6.1).** Set both `capabilities.dispatcher.enabled` and `fastRouting` to true through the
shared mode editor API to replace the dispatcher call with local rules, including for short requests.
Omitting the flag or setting it to false preserves the existing model path. The mode owner can preview
the rules even before enabling them with `POST /api/shared-modes/:id/routing` and `{ text }` (1–32000 characters,
nonblank). Foreign modes return 404. The response is a DispatchDecision, also stored on the dispatcher stage
during live routing. Its `routing` describes the active mode, scenario, skills, declared tools, complexity,
missing input names, next action and reason. Preview uses the saved capabilities and never sends a model request.

`prompt/studioRouting.ts` reuses keyword ranking. Only tied top matches trigger a read of the caller's
last 30 UTC days of work counters from `studio_usage_daily`. Scenario IDs are shared across that user's
modes and projects. Higher success rate wins, then lower estimated item cost per send, then catalogue order.
Missing measurements skip that comparison. Required inputs use explicit `name: value` or `name=value`
in the current request. Missing inputs prompt one clarification before loading the scenario. Ready scenarios
use the usual skill expansion and model permissions. Without a scenario, multi-step requests prompt a plan
and confirmation, while simple requests go straight to the answer model. Planning and clarification are
prompt instructions. They do not change tool permissions.

The default model dispatcher (`prompt/dispatcher.ts`) is one tool-free call before the turn (`executionDisabled`, no session), made from
`turns.ts` right before the provider is resolved. It sees descriptions only (`dispatcherPrompt`) and answers JSON
`{scenario, skills, instructionsOff, reason}`. `parseDispatcherAnswer` drops unknown ids, never turns off a required
instruction and takes the model from the scenario's `models` — the first one the user may run. A timeout (25 s), an error or
an unreadable answer gives `null`: the turn runs with the full set. The dispatcher is skipped for requests shorter than 12
characters and for delegated turns. Its model is `dispatcher.model`, else
`codex:gpt-6-luna`, else `claude:haiku` (`dispatcherModel`); it runs at low reasoning effort. The choice is shown as the first
line of the reply («🧭 Диспетчер: …»). The model of the scenario replaces the conversation model for this turn only.

Not done yet: a model per step of a scenario, and server-side restriction of tools to the scenario's list (the list is a
hint for the model).

### The operator on capabilities (2026-12-25)

`apps/server/src/operator/operatorCapabilities.ts` holds the operator rules as a capability set:
instructions sent every turn (role, notes, minimal tools, cause before retry, cards, secrets,
report, the tool map), skills loaded on demand (confirmations, prod maintenance, machines, board,
stands, code, notes, models, laboratory) and scenarios (ship, release, Core UI release, redeploy,
image build, train resume, card, pull request, Make stand sync, development stands on a machine, prod check, model login errors, defect
from logs). `OPERATOR_CAPABILITIES` points to the set, so operator conversations get it merged
with their shared mode by `turnMode`, the legacy `OPERATOR_INSTRUCTIONS` text is not sent, and the
dispatcher (default model `codex:gpt-6-luna`) picks the scenario and skills before the turn. Setting
`OPERATOR_CAPABILITIES` to `null` returns the legacy text. Laboratory result on the 49 operator
tasks: legacy text 42 on qwen-3.6; the set with the dispatcher 47 on qwen-3.6, 48 on haiku and
gpt-6.2-sol. Change an entry only together with a laboratory rerun of the operator tasks: pass the
edited set as the `capabilities` draft of a variant and compare with a variant without it.

The set the operator actually uses is stored in the system shared mode `shared:sislexa-operator`
(table `shared_modes`): once that mode holds capabilities they are the whole operator set, and the
constant in `operatorCapabilities.ts` is only the seed for an empty mode and the base for other
operator modes. An instruction, a skill or a scenario is therefore changed in the Studio editor of
the mode, or by `PUT /api/shared-modes/shared:sislexa-operator`, and applies to the next turn —
no release. Check a change in the laboratory first with the `capabilities` draft of a variant.

**The current message closes a cold-start prompt (2026-12-25).** A stateless engine (a direct local model) and
any turn without a session get the whole history first and the rules after it, so the message to answer sat in
the middle of the prompt. In a long operator conversation on production the local model then answered an
earlier request or described a release and a file edit it never made (`numTurns: 1`, no tool calls). When the
history has more than one message, `turns.ts` appends `currentMessageTail`: the mark `CURRENT_MESSAGE_TAIL`,
the text of the message (up to 4,000 characters) and, when the dispatcher chose a scenario, one line telling
the model to follow its steps from the first one.

A first message has no history, but a mode can put more than 100 KB of rules after it. Since 2026-12-27 the
message is also repeated when more than `RULES_BEFORE_TAIL_CHARS` (8,000) characters follow it. Measured on the
local model with 108 KB of mode rules, two runs of four interface tasks each: 5 and 3 of 17 defects found without
the repetition, 10 and 9 with it; three of eight answers without it had no required final line. Code tasks did
not improve. Resumed sessions are unchanged.

### Studio autonomy

`routes/studioAutonomy.ts` exposes authenticated policy and operation commands at
`/api/studio/autonomy`. Its route-local `preHandler` validates project membership
and owner-only project policy updates after authentication. `studio/autonomy.ts`
intersects user, project, scenario and operation limits with deny precedence; checks
goal, expiry, budget and stop before every step; and requires separate exact-term
confirmation for order and payment. Outstanding executor keys are reconciled by
receipt and are never replayed. Operations retain completed steps and a decision
journal keyed by operation and policy version. Strict command schemas and normalized
executor failures keep credentials and provider error text out of persistence.
`registerStudioCart` installs this router and applies the same add restriction before
executing the existing cart stage.

#### Native AI Studio cart acceptance

The current server acceptance procedure is `docs/acceptance/studio-q3-18-server.md`,
linked from the native demo guide. The demo commerce adapter in
`studio/demoShop.ts` keeps receipts separately from cart quantities, so an
interrupted add is checked through `CartProvider.commerce.verified` and is not
replayed. The observable result is the authenticated demo-shop state at
`GET /api/studio/demo/shop`. The older numbered `native-ai-studio-cart-acceptance-2`
anchor is not a route or a current section; use the section 18 acceptance document
for autonomy checks and the native demo guide for setup.

## Studio variables and secrets

The authenticated Studio variables API stores names in personal, project, shared-mode and system scopes. `StudioVariables.resolveStudioVariables` checks that each requested scope is readable and overlays entries by name with priority mode over project over personal over system. Ordinary variables resolve to their value; secrets resolve only to ciphertext. Decryption is a separate tool-boundary function and stage one does not add either kind to prompts or model responses. The implementation and access checks are in `apps/server/src/studio/variables.ts` and `apps/server/src/routes/studioVariables.ts`.

`studio_variables` uses `(scope, owner, name)` as its unique binding. Secret content is AES-256-GCM ciphertext authenticated with `scope:owner:name` as AAD. REST descriptions expose a secret's metadata and `hasValue`, never its value or ciphertext. Each successful create, update or delete writes only the variable ID, version, action, actor and timestamp to `studio_variable_audit` in the same transaction; see `apps/server/src/db/repos/studioVariables.ts`.

## Capability catalog after dispatch

After any dispatcher choice, an empty one included, the catalog of the turn is one line of ids (`catalogIds` in
`instructionsForMakeTesting`): the dispatcher has read every description. The titles of the interface testing mode took 6.4 KB of every call: 13 % of a Make turn's input and 33 % of a chat turn's.

A scenario whose skills exceed 8,000 characters together (`SCENARIO_INLINE_LIMIT`) carries only the skills that its steps
name by id; the others are listed with their `when` and loaded on demand (`deferredSkills` in shared `capabilities.ts`). In the
interface testing mode `defect-recheck` took 27,700 characters, sent again with every call; now 4,400. To keep a skill inline,
name its id in a step.

After a successful dispatcher result, including an empty selection, the selected scenario, its linked skills and separately selected skills remain full prompt entries. Other scenarios and skills form one line of ids with the instruction to fetch an entry through `capability_load` only when it is needed. If dispatch is disabled, skipped or unusable, there is no selection and the original catalog with `when` descriptions remains. `apps/server/src/prompt/chatInstructionFilter.ts` supplies the same rendered entries to turn assembly and the context inspector; model-stage snapshots retain the actual outbound system and prompt strings.

`capability_load` is independent of the dispatcher selection. `apps/server/src/kb/kbMcp.ts` resolves the requested ID against the conversation's complete effective mode, so an unselected scenario or skill can still be loaded in full. Unknown IDs return the complete available-ID list.

## Turn usage across model calls

Turn-stage accounting retains input, output, cache-read and cache-creation tokens for dispatcher, summary and primary model calls. Dispatcher and summary stages persist their own `costUsd`, priced with each stage's resolved model when the provider does not report a cost. Studio turn totals include all three kinds, but detect whole-turn counters or costs already present in turn `meta` and do not add auxiliary calls twice. Primary-model attribution, request bytes and `ModelAttemptMetrics` remain model-only.

## Plan stages: checker and material (2026-12-28)

Code: `apps/server/src/roles/`. The checker does not retype stage results. It places
`{{stageId}}` marks and `insertResults` in `assemble.ts` replaces them verbatim in one
pass; a mark of an unfinished stage is dropped and the gap stays in `missing`. The
checker never receives the request material (`material: "request"` goes only to stages)
and is told not to report that as a gap. The planner does not add a stage that only joins
results, puts the required answer format into `goal`, and carries the user's working
instructions (tool, command, machine, path) into each stage task.

The planner has three outcomes: `answer`, `forward` and `plan`. `forward` hands the request
to the ordinary turn: the same model with history, tools and write access, no plan in the
message, planner spend included in the turn total. It is the default for file reading,
small checks and code changes. A plan is only for an explicit request or for at least two
large independent read-only parts, because measured stages cost 2.5-6 times more without
better answers. Prompt cases live in `roles/cases.ts`.

The planner runs on the user's own model, so it is not called by default (2026-12-28). The
dispatcher adds `"plan": true` to `forward` for an explicit plan request or at least two large
parts; `PLAN_REQUEST` in `route.ts` calls the planner for the words «план», «этап» even when the
dispatcher is skipped or fails. Any other forwarded request goes straight to the main model.
A request the dispatcher cannot answer (attachment, link, stand, over 400 characters) makes no
extra call up to 1,500 characters; a longer one is shown to the dispatcher only for this
decision. `plannerContext` gives the planner the last 24,000 characters of the conversation.

A page check that names an address runs without the conversation (`cleanCandidate`,
`cleanPlan`). Without an address in the request, the page open in the browser of the
conversation is used and is written into the stage task.

`VC_ROLES_READ_MODEL` (`provider:model`, empty by default) runs read-only stages, including the
clean page check, on that model when `readTarget` finds it cheaper than the chosen one and the
user and the deployment allow it. Stages with images and stages that write stay on the chosen
model. A failed stage is repeated once on the chosen model and both attempts are counted. On the
ten-point page check GPT-6.1 Terra was right in all six runs for 0.05-0.08 $ against 0.28 $ on
GPT-6.3 Astra; GPT-6 Luna cost 0.01 $ but was wrong in two runs of six, so production uses Terra.

Two KB MCP tools of a roles turn hand work to a separate read-only stage on the read model
(`roles/stageTool.ts`); the stage gets only the task and returns only its conclusion:

- `page_check`, when the turn has a browser: a clean browser stage checks a page after an edit.
- `research`, optional, when the turn has Make or a machine: a stage searches the code and names places as
  `stand 2, path:12-40 — why`; the server reads those lines through the read-only Make address and adds their exact
  text (`roles/codeRefs.ts`), so the stage does not spend output tokens on copying code. With Make the stage gets only `stands_list` and
  `stand_files` (`searchBase`): no other service, no hints of theirs, no choice of mode skills.

`research` is off unless `VC_ROLES_RESEARCH=1`. The main model calls it only when a search and three reads of its own did not settle the place, or several subsystems are involved: a small edit is found faster without a separate stage. Its first version, which copied fragments itself, was measured on 2026-12-28 with GPT-6.3 Astra, two runs each, all
answers right: a narrow code question costs $0.255 and 42 s directly, $0.284 and 108 s through `research`; a wide
question $0.52 and 113 s directly, $0.524 and 216 s through `research`. The main model re-reads its own request at
every step, so a cheaper reader does not pay off. What does: the dispatcher's own answer to a simple message
($0.0005 against $0.032), `page_check` and the short history.

Comparing on real work:

- `VC_STAGE_TRIALS=codex:gpt-6-luna,claude:haiku` (up to three) gives every `research` task to these models as well,
  on the same input. Their answers stay in the journal (`role_data_json.answer`, stage id `research-1-trial1`) and never
  reach the main model; a trial the turn outlived is recorded as cancelled. `VC_STAGE_TRIALS_WAIT=1` waits for them
  (measurements only). Every trial is paid for, so both are for development stands.
- Processing mode `dispatcher` (`Conversation.processing`, offered while `dispatcherMode` is in the system capabilities, i.e.
  with `VC_ROLES_MODE`): one cheap call (`roles/shadowDispatch.ts`, the `dispatcher.model` of the mode or the default) reads
  the request, the last four messages, the names of modes and skills and the user's earlier limits. `answer` with a sure
  ready text is stored as the reply without another model; `worker` starts the chosen model without a provider thread, with
  the chosen skills in full and only the chosen messages (`prompt/chosenHistory.ts`: none, the last six, or the last four
  plus four found by word stems); `plan` goes to the planner of the roles mode. Prohibitions and permissions of the user are
  added by the server word for word whatever was chosen. An unreadable choice is asked for once
  more; a failed or unsure one takes the ordinary route or the chosen model. The reply keeps the choice in `meta.dispatch`; such replies count as made outside the provider thread, so the next
  ordinary turn is told about them. When the user picked no mode, the dispatcher may
  take one for this turn only: an available mode of the same conversation kind, never an operator one. Its texts, skills and
  context switches apply; the model, the confirmations and the stored conversation mode do not change. A mode under a studio
  incident is left out. `meta.dispatch.modeName` names the mode that was used.
- It names at most three skills (`MAX_SKILLS`): the full text of a skill is about 7 KB and is paid for at every step.
  The others stay in the catalog, and the worker takes one with `capability_load` when the work needs it.
- After the dispatcher chose a change of code, `changeCode` (`sure`) starts the first file search together with its gate when
  the stand is clear from the request; a refused gate then costs that one cheap search, counted in the turn.
- A request that asks to wait for a confirmation («до моего подтверждения ничего не выполняй», `asksToWait`) always gets its
  plan shown first, even a cheap one that only reads.
- `callRole` repeats a planner or checker call once after 15 s when the provider answered 429; the dispatcher call is not
  repeated, because the turn goes on without its choice.
- A provider refusal with 429 has its own reason `provider_busy`. A turn without tool calls waits 15 s and repeats once, the
  dispatcher choosing again; after the second refusal the advice is to take another model; clients that do not
  know the reason show it as unknown.
- `model_unavailable`: the runner answered, but the machine with a local model (Qwen, Inkling on m5) did not. The turn is not
  repeated, the question stays in the queue as failed, and the stored error is a sentence for the user (`modelUnavailableMessage`).
  Another Core receives the same sentence through the model API and recognises it.
- A step of `changeCode` refused because the last answer of its thread is still closing waits 4 s and repeats in the same
  thread; starting the search anew cost a second full read of the code.
- `history: search` ranks passages of about 600 characters by BM25 (`prompt/chosenHistory.ts`), with the words of the user
  weighted higher, and hands over only the passages that matched. On ten questions about old agreements of an 1893-message
  conversation the counting of common words found 3 of 10, the passages 6 of 10 by the question alone.
  An answer of the dispatcher that leans on a conversation longer than the four messages it saw goes to a worker with this
  search instead, and so does every whole question the dispatcher wanted to answer from the latest messages. The 40 best passages go to the chosen model at once: a separate pick by the cheap model saved 0.04 USD but
  added 7 s and dropped needed passages.
  The worker is told they are excerpts: a decision missing from them is asked for, not declared absent.
- The dispatcher also lists `parts`: separate areas the request names. Three or more with some data to read make the path
  `plan` whatever path the model named (`PLAN_PARTS`), because it often sends such work to one worker, which then reads
  everything in one growing context. A part counts only when it is real work with its own result: the same small change in
  several places, properties of one object, dependent steps and a choice between variants name no parts. A `report` skips the short answer from code: its few fragments never suffice.
  A change of code in a Make conversation is the exception: it goes straight to the direct change, several places at once,
  unless the user speaks of a plan or a confirmation (`namesPlan`). The planner used to answer that no plan was needed.
- The checker of a plan is asked once more when its answer is not the promised JSON (`roles/assemble.ts`); before, one
  slip of the format replaced the summary with the raw outputs of the stages.
- A `plan` choice always reaches the planner (`needsPlan` in `roles/route.ts`). `roles/forecast.ts` decides whether the
  plan waits for the user: it does when a stage writes, or when the median price of the user's finished stages of earlier plans on the same
  model, times the stages, exceeds `Settings.planApprovalUsd` (default 0.3). Fewer than five earlier stages give no price,
  and only a writing plan waits. The numbers and the reason go to `TurnMeta.planForecast`. Prices of plan stages live in
  `turn_stages.role_data_json`, not in `cost_usd`. `VC_ROLES_REQUIRE_APPROVAL=0` still never waits.
- In this mode a question about the code of a stand (`data` is only `project_code` and `stand`, no attachments, not a
  change) needs no tool loop: `roles/codeAnswer.ts` lets the cheap reading model name the places in two calls and the chosen
  model answer from them in one, with one request for more code allowed. No single stand, no place found or too little code
  returns the turn to the ordinary worker. A question about what a page shows (`open_page`) goes the same way: the page
  check stage looks, with the login the user named earlier for that stand, and the chosen model answers from its report.
  A choice without any data or skills (an agreement from the talk, a text to write) is one call of the chosen model without tools.
  Other workers of this mode get the cheap page check and search tools of the roles mode. `VC_CODE_ANSWER=0` turns all
  three short answers off.
- `VC_SHADOW_DISPATCHER=1` records the same choice beside turns of the other modes (stage `shadow-dispatcher`). It is
  never waited for, never changes the turn and is left out of the turn's price, time and usage statistics.
- A pair is one Make request run in the ordinary and the roles mode at once, each on its own stand. Core keeps the
  statistics: `GET/POST /api/lab/pairs`, `POST /api/lab/pairs/:id/choice` (`routes/modePairs.ts`, table `mode_pairs`,
  contract and rules in `packages/shared/src/modePairs.ts`). The rule drops a variant with new errors, then takes the
  verdict of a blind judge, then the cheaper one, and the faster one when prices differ by less than 5 %. An unchecked
  or unjudged pair waits for a person; the choice of a person is stored beside the automatic verdict. The summary
  averages modes, stage purposes and models. Core does not start pairs yet: scripts of the operator do.

Each tool runs one task at a time, its cost joins the turn, and it stops with the turn.
A call longer than four minutes answers `running` with an id and is asked for again. Runner 0.3.38 is required: it raises
the Codex limit of a tool call from 60 s to ten minutes. The limit of 45 s used before cost one more step of the main
model, with its whole context, for every search and most page checks. `stand_check` and `page_check` run in one step. One task covers the whole page check, up to five points:
the scenario at one width and only measurements at the narrow one; a repeat checks only the corrected point. Three full
widths took 154 s and their repeat 185 s in a paired run. In Make `page_check` first asks the preview panel
for its status (`previewState`): without an open panel it answers at once instead of starting a stage that can
only find that out (two such attempts took 90 s in a paired run). With an open panel the task opens with the stand
behind the proxy address (`StandProxy.standOf`, `roles/previewFact.ts`): a clean stage took the lease port for another
site and refused the check, so one check cost three stages.

Stages receive every service with `ro=1`. KB MCP then registers only the tools `labEffect` calls `read`:
no releases, no deployment and no stages of its own.

A roles turn has no saved thread, so every model step reads the whole prompt again. It therefore
carries only the latest `VC_ROLES_HISTORY_CHARS` characters of history (12,000 by default, half of
that next to a conversation summary, which is as long itself) plus the summary, with a hint to use the
history tools, and the short catalog of mode skills. Without the history tools the full budget applies.
When the role dispatcher is known to be skipped (`goesPastDispatcher`), the dispatcher of the mode runs
instead: it chooses the skills and turns off optional instructions, and the catalog shrinks to ids.

Laboratory runs skip plan approval. The same condition (`planApproval` in `turns.ts`)
decides whether the request material is prepared, otherwise stages stop with missing input.

Measured on production with gpt-6.1-terra: short self-contained tasks gain no quality from
stages and cost 4-6 times more; see the comparison in the hybrid mode plan.

### Screenshots in the one-call code change (2026-12-29)

A request with one to four pictures no longer leaves the one-call edit (`roles/codeChange.ts`). The reading
model gets the pictures once (`screenshotText`, stage `worker-change-image`) and returns the section, the marked place and the
visible labels as text. The search and the editor work with that text; the picture itself is not sent again.
The ordinary route follows when the picture itself is needed (`clear: false`: a design to repeat, colours to match), when an
attachment is not a picture or was not loaded, or when the runner does not accept input images. `chatInputImages` with
The gate of the change runs beside this call and is only told that a picture is attached.
`SCREENSHOT_SIDES` tries 1600, 1280, 1024 and 768 pixels and takes the largest that fits 128 KiB, the limit of the model API.
Paths and sign-in details are taken only from the words of the user, never from the description of a picture.

A step of the one-call edit that the provider refused with 429 is repeated once after 15 seconds; a lost connection is repeated at
once. If the second look at the edit still fails, the edit stays and the report says that the comparison with the request did not happen.
The page check takes the login of the stand from the request, and otherwise from the latest message of the user in this
conversation that names the same stand by number or address (`earlierLogin`).
The report says «ПРОВЕРЕНО», «ПРОВЕРЕНО ЧАСТИЧНО» (some points had nothing to look at) or «НЕ ПРОВЕРЕНО»; only the last one, or an answer
that asks for more, returns the turn to the ordinary route, and the report goes with it so the work is not repeated. The check
takes the skills the dispatcher chose instead of choosing again. Up to five places on pages (`PAGE_CHECK_POINTS`) are one check
and not a plan: stages with the browser run one after another anyway. When the request speaks of a window height, of
accessibility or of a screen reader (`needsChromium`), the server opens the stand in a Chromium window before the check
(`openStandWindow`, the Make tool `make_stand_window`) and closes it afterwards; a window that was already open stays. The check acts on the page
without seeing the conversation, so `pageCheckStage` gives it the earlier prohibitions of the user (`userLimits`) as constraints.

What each stage of this mode takes and returns. A stage gets nothing else; the server checks the answer.

| Stage | Input | Answer | When the answer is refused |
|---|---|---|---|
| Choice (`shadowDispatch`) | request, last 4 messages, names of modes and skills, scenarios with their conditions, limits | JSON `ShadowChoice`; unknown ids dropped; a chosen scenario always goes to one worker with its full text | asked once more, then the ordinary route |
| Page check (`pageCheckStage`) | request, page or stand, login, limits, up to 2 skills | `result` with a verdict in the first line, or `needs_input` | the report goes to the ordinary route |
| Search in code (`answerFromCode`, `changeCode`) | question, map of files, found lines | JSON with paths and line ranges; the server reads the source itself | the ordinary route |
| Change (`changeCode`) | request, context, source of the places | edit blocks, `НУЖНО:` or `ИТОГ:`; types and tests run by the server | one repair, then the ordinary route with a note |
| Answer (`answerFrom*`) | request, report or source, chosen messages, limits, wishes about style | text for the user, or `НУЖНО:` | the ordinary route |

Only the answer knows the language and style the user asked for.

## Role plans with file changes

File-changing stages are opt-in: Core accepts and advertises them only when role
mode, plan execution and `VC_ROLES_WRITE` are enabled. A plan containing `write`
opens one `PlanWorkspace` on the machine and Git directory selected for the
conversation before any stage call. All readers and writers in that plan use the
copy. Readers may run together; a ready writer waits for active readers, then
blocks later readers until its result is committed or the copy is reset. A split
may contain `write` only below a write parent. Laboratory role runs reject such
plans. The orchestration is in `apps/server/src/roles/run.ts` and
`apps/server/src/roles/execute.ts`.

`PlanWorkspace` in `apps/server/src/roles/workspace.ts` is the remote Git-copy
adapter. It opens or resumes a copy under one operation UUID, exposes the plan
base and mutable head, commits one successful write stage, lists that commit's
paths and the aggregate summary, returns first-parent history, resets to the
current head or to a validated commit belonging to the plan, serves bounded
per-file diffs and closes the copy. A failed, cancelled, timed-out,
input-requesting or splitting writer is reset to its pre-stage head before
another stage can start. Successful consumers receive the commit, changed-file
count and paths. Package-manager commands in a plan copy detach borrowed
`node_modules` symlinks before installation; see
`apps/server/src/mcp/remoteBashMcp.ts`.

Saved-plan recovery loads durable stage outputs and compares their recorded
change commits with the copy's first-parent history. It invalidates explicitly
retried stages, descendants and consumers, rewinds to the last still-valid
commit, and reruns the invalid suffix, including later writers. A server restart
marks running or waiting stages cancelled through the journal; continuing uses
the same workspace UUID, machine and directory. Cancelled or budget-exhausted
plans keep the copy but publish no apply operation.

Only a `done` or `partial` plan with a non-empty aggregate diff publishes
`planRun.changes`. Saving the answer creates `plan_changes`: the durable
apply/revert operation keyed by the workspace UUID, with original machine,
directory, base/head commits, normalized file summary, status, conflicts,
error and expiry. `PlanChangeService` checks ownership and repository-write
permission, serializes mutation with the Git workspace lock, recovers uncertain
apply/revert results by observation, provides bounded file diffs, and updates
the originating message. Changes remain in the isolated copy until the user
confirms apply; the checker is explicitly told not to claim otherwise. See
`apps/server/src/roles/changes.ts`, `apps/server/src/db/repos/chat.ts` and
`apps/server/src/db/schema.ts`.

The separate `plan_workspaces` record retains operation UUID, user,
conversation/message IDs, original machine and directory before a
`plan_changes` row exists and deliberately has no conversation foreign key.
This lets cleanup close an expired interrupted copy or a copy orphaned by
conversation deletion. A completed no-diff plan closes immediately. Maintenance
keeps the location when the machine is offline and retries later; after confirmed
removal it forgets the workspace record. Expired published changes are closed
only after access and lock checks and then both records are removed.
