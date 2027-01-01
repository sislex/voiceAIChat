---
updated: 2026-12-25
checked: a7cbda58d
title: LLM: claude/codex CLI, ходы, stream-json, gateway
aliases:
  - /api/model-runner/v1
areas:
  - scripts/model-login.mjs
  - scripts/model-login.test.mjs
  - apps/server/src/claude
  - apps/server/src/codex
  - apps/server/src/turns.ts
  - apps/server/src/auth/statusState.ts
  - apps/server/src/session.ts
  - apps/server/src/prompt
  - apps/server/src/anthropic
  - apps/server/src/cc
  - apps/server/src/mcp/remoteBashMcp.ts
  - apps/server/src/mcp/runProcesses.ts
  - apps/server/src/mcp/historicalEvidence.ts
  - apps/server/src/server.ts
  - packages/shared/src/streamJson.ts
  - packages/shared/src/codexStream.ts
  - packages/shared/src/prompt.ts
  - packages/shared/src/tools.ts
  - packages/shared/src/questions.ts
  - packages/shared/src/images.ts
  - packages/shared/src/kb.ts
  - packages/shared/src/kbGaps.ts
  - packages/shared/src/auth.ts
  - packages/shared/src/protocol.ts
  - packages/shared/src/types.ts
  - packages/shared/src/llmAccess.ts
  - packages/shared/src/pricing.ts
  - packages/shared/src/contextUsage.ts
  - apps/server/src/chatModelPolicy.ts
  - apps/server/src/db/database.ts
  - apps/server/src/db/schema.ts
  - apps/server/src/db/schemaPg.ts
  - packages/ui/src/remote/index.ts
  - packages/ui/src/App.tsx
  - packages/ui/src/components/SettingsModal.tsx
  - packages/ui/src/components/ConversationSettings.tsx
  - packages/ui/src/store/domains/settingsStore.ts
---

# LLM: claude/codex CLI, ходы, stream-json, gateway

## Call context and turn spend

Core preserves Claude's cumulative result in `claudeSessionCostUsd`. On resume,
`claudeTurnCost` subtracts the previous value for that session. An unusable
baseline leaves the turn cost unknown. Codex input is already net of cache
reads after `codexTurnUsage`. The latest `contextInputTokens` can be smaller
than cumulative input. The [context report](protocol.md#turn-context-quality)
uses the latest observation for window fill when only a stage total survives.

`ContextCalls` groups output updates with the current input and checks cumulative
deltas against the final counters. Make flow children have separate observations.
The cold-start message count excludes the current message. A byte estimate for
the rendered history can also include a summary.

The [skill recommendations endpoint](protocol.md#skill-proposals-and-moderation)
uses published methods with aggregate permission. It ranks by applicability,
quality, coverage and mean cost. Ordinary turn dispatch does not call it.

## Studio context in workspace turns

Core checks quarantine before routing and again before model dispatch for
isolated runs and, with `VC_STUDIO_QUARANTINE=1`, ordinary turns. The flag
defaults off. A replay uses the original attempt's mode and builtin revisions.
Isolated verification can exercise a newer candidate. Three distinct input
digests with errors or failed claims trigger quarantine of a monitored shared
mode version. See [moderation](protocol.md#studio-item-quarantine).

`VC_STUDIO_KNOWLEDGE=1` enables optional defaults when the effective KB
mode is automatic. Replay, Lab isolation, delegation and assistant context
skip this lookup. Disabling project binding removes the project from the
lookup. Selection matches the goal and all condition phrases in the request,
then keeps up to five defaults, preferring personal over project over system
for a given key. Explicit key assignments suppress the corresponding default.
`turns.ts` folds the selected content into the snapshot knowledge revision.
Tool observations inherit the active model attempt so retry evidence stays
with the correct attempt.

## Local CLI authentication: subscription or Sislexa Core

`scripts/model-login.mjs` is a standalone Node 22+ script (no npm dependencies).
From a clone, these three commands connect both CLIs, inspect the connection and
restore their previous configuration:

```bash
npm run model:login -- login
npm run model:login -- status
npm run model:login -- logout
```

A copied file works with `node model-login.mjs login|status|logout`.
Login asks for the Core URL and a model token with terminal echo disabled.
The URL defaults to `SISLEXA_MODEL_API_URL`, otherwise
`https://89.125.68.35`, the production default used by the thin-client launcher
(`DEFAULT_MODEL_API_URL` in `scripts/public-build.mjs`). A URL ending in
`/api/model-runner` or `/api/model-runner/v1` is normalized to its Core base.
For automation use `--core URL --token-file /private/model-token`, or pipe the
token into stdin. There is deliberately no command-line token option. For a
private Core CA, set `NODE_EXTRA_CA_CERTS` to the trusted PEM file before running
Node and the CLIs; certificate verification is never disabled.

Before changing settings, login calls `GET /api/model-runner/v1/health` with
Bearer authentication, a ten-second timeout and no redirects. It requires the
selected provider names in `capabilities.providerProxy` (an array, a
`providers` array, or a map with true-valued provider names). HTTP errors,
unreachable Core and missing capability leave CLI settings and the token alone.
This client does not implement the Core provider routes.

The shared token file is `~/.sislexa/config/core/model.token`, mode 0600;
`SISLEXA_HOME` overrides the root. This is also the token-file integration
contract for the Delivery Control worker: the worker reads the same file.
The worker implementation belongs to Delivery Control, not this Core command.
A small Node helper beside the token reads it when a CLI needs credentials.
Neither CLI config nor helper arguments contain the token. Recovery state in
`~/.sislexa/state/model-login.json` is also private (0600).

Claude gets `env.ANTHROPIC_BASE_URL=<core>/api/model-runner/v1/provider/anthropic`
and an `apiKeyHelper` command. The command temporarily clears the higher-priority
API-key, bearer-token and third-party-provider environment settings; their original
values are saved. It leaves `.credentials.json`, OAuth login and the OS keychain
alone. The helper has priority over the stored subscription according to
[Claude authentication precedence](https://code.claude.com/docs/en/authentication#authentication-precedence).
The opt-in test verifies the actual request with synthetic stored OAuth credentials
and inherited API credentials, without logging in to or calling a real provider.

Codex gets `model_provider = "sislexa"`, the
`/api/model-runner/v1/provider/openai` base, `wire_api = "responses"`, and
`model_providers.sislexa.auth.command/args` for the file helper. Use a current
Codex supporting [command-backed provider authentication](https://developers.openai.com/codex/config-reference/).
Its current profile format is a sibling `sislexa.config.toml`, selectable with
`codex --profile sislexa`; the main file also selects Sislexa for ordinary
`codex`. An old top-level `profile` selector is saved and removed while connected.
Other TOML text is retained without serialization. Existing Sislexa provider and
profile settings are saved for restoration. `auth.json` is never changed.
`CLAUDE_CONFIG_DIR` and `CODEX_HOME` overrides are respected.

`--only claude|codex` limits initial connection or disconnection. This permits
one CLI to use Sislexa while the other keeps its subscription; partial logout
keeps the shared token until the last managed CLI is disconnected. Login is
idempotent. Because the token and Core are shared, replacing either also updates
already-connected CLIs, validating their providers first. Logout restores exact
original bytes (or removes settings files that did not exist). It preserves
unrelated Claude changes and appended Codex settings made while connected.
Conflicting manual edits stop restoration before any credentials move; the
saved before/after texts remain in the private state file for recovery.
After the last CLI disconnects, logout archives the token as
`state/model.token.<uuid>`; partial logout keeps it for the other CLI.
The former subscription login is available again, subject to its normal expiry.
Restart running CLI sessions after switching. Explicit CLI flags, project or
managed settings can still override user settings; status reports the managed
user configuration and an authenticated Core health check, never the token.

Tests: `node --test scripts/model-login.test.mjs` uses temporary homes and a Core
stub. `MODEL_LOGIN_LIVE_CLI=1 node --test scripts/model-login.test.mjs` additionally
runs installed CLI binaries against loopback with synthetic credentials and a
deliberate provider error, verifying routing and authentication without model
spend. Verified on m6 with Claude Code 2.1.332 and Codex 0.172.0.

## Make window browser routing

A selected embedded Make target uses the Make preview surface. When Make reports
no embedded target for a separate stand window, the turn retains the bound
Reader conversation route. Core supplies the saved window URL to the authorized
Reader model target so the paired Reader can recover after a runner restart;
see [window recovery](features/make-browser.md#stand-window-recovery).
The `mcp-browser-preview` configuration still gates both routes.
A stand window opened by the model later in the same turn is picked up as well: `modelTarget` in
`playwrightReaderBridge/localCore.ts` checks before every action whether the bound window of the Make conversation is open.

## Local stand consumer mode

With `VC_CHAT_MODEL_API=true`, `server.ts` skips local ChatAccounting even when
Billing is configured. `turns.ts` disables workspace context/tools when the
consumer's tool transit is unavailable or `chatTextOnly` is enabled; otherwise
its own workspace tool policy still applies. The upstream Core admits and settles the
request against the API token owner. `scripts/stand.mjs` sets this flag together
with `VC_CHAT_TEXT_ONLY=true` and `VC_CHAT_REQUIRE_BILLING=false` when the
`SISLEXA_MODEL_API_URL`/`SISLEXA_MODEL_API_TOKEN` pair is configured. Setting only
`VC_CHAT_REQUIRE_BILLING=false` does not bypass a configured local Billing service.
See [stand configuration](deploy.md#стенд-за-3-шага).

## API моделей

Models/full API tokens also authorize the opt-in [speech API proxy](stt-tts.md#speech-api-proxy).
Model health advertises available kinds in `capabilities.speechProxy`; speech keeps separate tariff checks and limits.

Core also exposes opt-in raw provider routes:
`ANY /api/model-runner/v1/provider/anthropic/*` and
`ANY /api/model-runner/v1/provider/openai/*`. Set
`VC_MODEL_API_PROVIDER_PROXY=true` (default false), `VC_LLM_RUNNER_URL`
and `VC_LLM_RUNNER_TOKEN`. The separate per-token concurrency setting
`VC_MODEL_API_PROVIDER_CONCURRENCY` defaults to 8. Before forwarding, Core
requires the runner's `/v1/health.capabilities.providerProxy` to name the provider
(`providerProxyProviders` in `routes/modelProvider.ts`: the runner sends the list of
providers with a working login, e.g. `["anthropic","openai"]`; `true`, `{providers}`
and a map of flags are accepted too); otherwise it returns 503
`provider_proxy_unavailable`. The public `GET /api/model-runner/v1/health` repeats
that list as `capabilities.providerProxy` while the flag is on, and omits it when
the list is empty: `model:login` connects a CLI only when its provider is named.
Until 0.1.648 Core compared the capability with `true` and did not advertise it,
so runner 0.3.13 made every provider request answer 503 and `model:login` refuse. It forwards to the runner's matching
`/v1/provider/*` path using its service credential, never the caller credential.
Request and response bodies stream unchanged; disconnect aborts the upstream fetch.
The existing LAN-only `/v1/messages` gateway is independent and unchanged.

Provider admission uses the same account capability, blocked-account, legacy
monetary limit and Billing reservation/start checks as model runs. JSON and SSE
usage (Anthropic message_start/message_delta, OpenAI Responses and chat completion
usage) is priced with the existing model catalog, including cache reads/writes;
OpenAI cached input is subtracted from total input. Settlements use the same
durable outbox and token sid attribution as model runs, appearing in token expenses.
`billing/chatAccounting.ts` owns the provider-specific reservation/start/settle path;
`routes/providerUsage.ts` only derives the priced settlement from bytes already
forwarded to the caller. No usage means zero charge. The observer retains at most 4 MiB per JSON/SSE record;
unparseable, oversized or unpriced records cannot produce a priced settlement.
A process crash during a raw request has no runner execution receipt: its durable
hold remains pending rather than querying the CLI receipt endpoint. Normal client
cancellation settles the usage observed before cancellation.

Core exposes the chat subset of the runner protocol under the canonical
`MODEL_RUNNER_API_PREFIX` (`/api/model-runner/v1/`) from
`packages/shared/src/protocol.ts`. `modelTokenAuthority` recognizes that prefix,
and `routes/modelRunner.ts` registers the exact public endpoints
`GET /api/model-runner/v1/models`, `GET /api/model-runner/v1/health`,
`POST /api/model-runner/v1/run` and `DELETE /api/model-runner/v1/run/:id`.
Filesystem, lifecycle/admin, preview grants, MCP inventory and executor accounting
receipts remain private (404).

To publish models, the provider Core must have Billing and a private remote runner
configured. A consumer points `VC_LLM_RUNNER_CLAUDE_URL` and
`VC_LLM_RUNNER_CODEX_URL` at `<provider-core>/api/model-runner` (without `/v1`)
and supplies the user's API token through `VC_LLM_RUNNER_TOKEN`; the remote client
appends the `/v1/*` operation path while preserving the Core API base path.

The canonical private wire contract is documented in
`llm-runner:docs/kb/http-api.md` and typed in
`llm-runner:packages/contracts/src/llm.ts`. `POST /v1/run` has a flat body
with `kind`, prompt, model and an optional caller-selected `runId`; the
response carries `x-run-id` and line-delimited raw CLI frames
`{t:'out'|'err',s}` followed by `{t:'exit',code}`. Blank heartbeat lines are
not output. Supplying the run ID lets the caller address
`DELETE /v1/run/:id` before response headers arrive. Core's public adapter
preserves these frames and the public run ID for `RemoteLlmClient`, while
using a separate internal operation ID for Billing, receipts and private runner
cancellation.

`routes/modelRunner.ts` selects the authenticated login's CLI profile and
Identity tenant; request `userId`, accounting context, cwd, permission overrides
and direct caller MCP URLs are discarded. An allowlist forwards prompt, model,
session ID, system instructions, reasoning preferences and validated visual inputs
for supported executors. Without an authorized transit, the request
enforces `textOnly` and `executionDisabled`. With transit, declared placeholders
are replaced by per-run provider relay URLs for the application's own tools;
see the tool-transit section below.
The catalog applies the same user/deployment model restrictions and engine role
rules as chat, without exposing engine URLs or credentials.

Admission requires `chat.use`, a non-observer role and configured ChatAccounting.
Billing reserves and starts before streaming begins. Exhausted monetary policy
returns 402 `insufficient_balance`; missing accounting fails closed with 503.
Like ordinary chat, these CLI executors cannot guarantee a finite monetary
bound: finite legacy limits and Billing's unbounded-execution rejection deny
admission rather than bypassing the policy. This API does not introduce a
separate balance ledger or payment collection.

`routes/modelRunner.ts` registers the authenticated token session and wraps the
remote client with `billing/chatAccounting.ts`: Billing admission and reservation
complete before dispatch. The durable outbox in `billing/accountingStore.ts`
stores the token sid, tenant, start timestamp and immutable settlement. The Billing
reservation additionally carries `application.tokenId=sid`, with Core as
origin/executor application. The runner context of a model API run carries no
`application`: the runner accepts it only from a managed service token of Core
and answers `invalid_accounting_context` to a master token, which is how Core
reaches the runner on production and on stands. Thus spend belongs to the user and workspace selected
from verified token authority, never to a `userId` supplied in the request body.

Cancellation and socket disconnect send the internal runner DELETE;
`ChatAccounting` then reconciles the authoritative execution receipt and settles
the actual usage. The runner returns a receipt only to the
credential that started the run and rebinds `originModuleId` to it (`master`, or the
application of a managed service token: `core`, `chat-production`), so Core
requires that field to be present but not to equal a fixed name; the other context
fields must match exactly, otherwise `execution_receipt_mismatch` keeps the record
pending. The outbox remembers when it first ran with this rule
(`chat_accounting_meta.settleSince`): records dispatched earlier could never settle
under the master token, so reconcile closes them with a zero settlement
(`unsettled-before-accounting:<id>`) instead of charging users in arrears.
Uncertain work retains its reservation, and pending receipts
continue to occupy the token's concurrency allowance. `GET /api/me/usage`,
called with an ordinary session or full token, adds `tokens` grouped by sid and
tenant from completed model-API settlements; reporting can lag the last output
frame until settlement. A models-scoped token cannot call that reporting route.

A caller that disconnects or deletes a run does not stop the executor: the text-only run finishes in the
background, its receipt settles the actual usage and only then the token slot is released (a killed CLI
reports no final usage, which used to leave an `uncertain` hold on the slot forever).
While such a run finishes, another run of the same conversation is refused by the runner (thread in use);
the stream then carries `{t:'err', s:'model_api_thread_busy'}` before the exit frame and the calling Core shows
«Предыдущий ответ в этой беседе ещё завершается…» instead of a bare CLI exit code. Other failure reasons are
not forwarded to the caller.

The calling Core (`VC_CHAT_MODEL_API=true`) does not wait for that run. On Stop it forgets the conversation's
provider thread, so the next message starts at once on a fresh thread whose prompt is rebuilt from the saved
history (the stopped part included). The stopped answer is saved with `meta.interrupted`, `meta.stopped` and
`meta.costPending`; the model API owner settles the cost later and Core reconciles the message through the polling described below.
A model API answer often arrives in one piece at the end, so Stop usually comes before any text: the stopped
answer is then saved with an empty text (for its note) and is left out of the rebuilt prompt.
`GET /api/model-runner/v1/run/:id` (same token sid) reports a run as `running`, `settling` (stopped, still
finishing or not yet settled) or `done` with `costUsd` from the settlement; the accounting record keeps the
public run id (`modelApiRunId`). After Stop the calling Core polls it through `LlmHandle.outcome()` every 30 s
for up to an hour and replaces the pending note with the cost (`costPending: false`, `costUsd`, pushed as
`chat.message`). Polling is in memory. A 404 (`run_not_found`: the run was stopped before admission and has
no accounting record, so nothing is charged; or a provider without the route) clears the note without a cost.
If a busy-thread refusal still arrives (for example a run abandoned by a restart), the thread is forgotten and
the message is retried once on a fresh thread instead of failing in the queue.

#### Text-only Claude turns never resume

A text-only Claude run (`textOnly`: a chat outside workspace mode, `VC_CHAT_TEXT_ONLY`, or a model
API stand) is started by the runner with `--no-session-persistence`, so there is no session to
`--resume`: the second turn failed with "No conversation found with session ID". `turns.ts`
therefore ignores the stored Claude session id for such turns and rebuilds the prompt from the
stored history (`coldStartPrompt`). Codex keeps its thread in the user profile and still resumes.

Text-only turns keep conversation history and the current message in `prompt`; Core chat
instructions and hints travel separately in optional `systemPrompt`. Make's text output
protocol is system content; current project files remain user data. The model API validates
`systemPrompt` as a string of at most 100,000 UTF-16 code units and forwards it to the runner.
Both health endpoints advertise `capabilities.systemPrompt: true`. Before dispatch,
`RemoteLlmClient` checks this capability (also when the endpoint is another Core's model API).
Missing capability or failed discovery preserves legacy behavior by appending the instructions
to the user prompt and omitting the field. Discovery cancellation never dispatches a run;
there is no model-run retry. Claude defaults to `--append-system-prompt`. Compatible runners
can replace the CLI instructions for [thin text-only turns](server-internals.md#consuming-models-from-another-core). Codex prefixes the instructions to stdin and retains text-only restrictions
and session resume. These changes require separate Core and runner rollout; an old hop still
uses the legacy combined prompt.

#### Make on a model API stand: files as text

A tool-free model API run carries Make project
files as text (`apps/server/src/makeTextFiles.ts`). Before the turn Core itself calls the Make MCP endpoint
(`make_list_files`, `make_read_file`; stateless JSON-RPC `tools/call` with the same `k`/`conv`/`turn`/`note`
address a model would get) and appends the protocol and the current text files (60 KB per file, 150 KB in
total, other files by name only) to the prompt. The model answers with `<make-file path="…">full content</make-file>`
and `<make-delete path="…"/>` blocks. After the answer Core writes them with one `make_apply_changes` call, so the
per-turn snapshot, the compile rollback and `make.changed` behave as with model-driven tools. The saved answer keeps
the text outside the blocks plus «Файлы проекта обновлены: …» or the refusal reason; the live stream shows
`📄 path…` in place of file contents. An explicit «План» makes the turn read-only; the automatic plan of big
requests is not applied in this mode. The toggle `mcp-make-files` switches the mode off, and an unreachable Make
leaves the turn an ordinary text answer.
`VC_MODEL_API_CONCURRENCY` defaults to 4 and
`VC_MODEL_API_REQUESTS_PER_MINUTE` to 60 POST run attempts per token in a
60-second window. Excess requests return 429. Rate windows and active public
run IDs belong to one Core process; durable pending accounting survives restart.
Tests in `routes/modelRunner.test.ts` exercise another Core's RemoteLlmClient
over real HTTP, a fake executor and the published Billing server. A second
buildServer instance also completes a WebSocket chat using only the runner URL
and full-token configuration (upstream Core owns Billing in this composition).
Coverage includes
profile spoofing, 402/403/429, cancellation, disconnect and sid attribution.


### Tool transit: the application keeps its own tools

Production switch: `docker-compose.yml` passes `VC_MODEL_API_TOOL_TRANSIT` (default `false`) to the
Core container; set it to `true` in the checkout `.env` and recreate the `voicechat` service.

An application that uses the model API owns its tools and its chat context; the provider adds none
and executes none. Because the model runs on the provider's runner, a tool call has to travel back.
The mechanism repeats what production already does (runner → MCP address of Core; a machine agent
behind NAT holds an outgoing socket), contract `packages/shared/src/modelToolTransit.ts`:

- **Application** (`VC_CHAT_MODEL_API=true`, `llm/toolTransitClient.ts`): opens a WebSocket to
  `/api/model-runner/v1/transit` with its model token. Before a run `RemoteLlmClient` replaces every
  MCP address of the request (`kbMcpUrl`, `remote.mcpUrl`, `makeMcpUrl`, …) with an opaque
  `transit:<slot>` placeholder, drops `attachments`/`cwd` and sets `toolOnly` and `transit.id`. While
  the run lasts it answers relayed HTTP requests for its slots from its own local endpoints. The
  provider never sees an address or a secret of the application.
- **Provider** (`VC_MODEL_API_TOOL_TRANSIT=true`, off by default; `llm/toolTransit.ts`,
  `llm/toolTransitRoutes.ts`): `POST …/run` with `transit` accepts placeholders only, opens run-scoped
  addresses `<VC_MCP_PUBLIC_BASE>/mcp/transit/<run token>/<slot>` and starts the runner with
  `toolOnly` — the application's MCP tools and no shell, file or web tool of the runner. Requests to
  those addresses are relayed over the application's socket without parsing the MCP content. The
  addresses stop resolving when the run ends; the log line `[model-api] tool transit` records the
  number of calls without content.
- **Limits** (`MODEL_TOOL_TRANSIT_LIMITS`): 24 endpoints per run, 4 MiB request, 16 MiB response,
  330 s per call, 2000 calls and 16 concurrent calls per run. A disconnected application fails the
  call with 502, a silent one with 504; the run itself continues and the model sees a tool error.
- **Compatibility**: health advertises `capabilities.toolTransit`. A provider without the flag
  refuses the upgrade, the stand's `modelApiTools()` stays false and its turns remain text-only as
  before. A run that declares tools without a live transit is refused with 409
  `tool_transit_unavailable` rather than started without tools.
- **Stale connection**: a provider restart or a sleeping machine can leave the application's socket
  open on its side only. The application pings the socket every 20 s (`heartbeatMs`) and drops it
  after two silent periods (`tool_transit_stale`); a 409 `tool_transit_unavailable` answer makes it
  reconnect at once (`tool_transit_refused`) and send the run once more over the new connection:
  the provider refuses before it starts or charges anything, so the resend cannot duplicate work.
  The user sees the «Канал инструментов…» error only when the second attempt is refused as well.
- **Trace**: `VC_TOOL_TRANSIT_TRACE=1` on the application prints `[tool-transit]` lines for every
  relayed request (server kind, JSON-RPC method and tool name, local handling time, status) to the
  process log. Stand measurements 2026-11-19: local handling 1–27 ms per request; each tool call
  costs one network round trip (~0.3–0.5 s from a Mac via Tailscale); MCP start-up of four servers is
  five sequential round trips (`server/discover`, `initialize`, `notifications/initialized`, `GET`,
  `tools/list`), about 0.3–0.6 s over a text-only start.

**Speed of a Make turn with tools.** The cost of a tool turn is the number of model calls, not the
relay: each call re-sends ~16 k tokens of CLI context (tools system prompt and deferred tool names),
while the text protocol makes one ~5 k-token call. Before 2026-11-19 a Haiku edit of a new project
took 6 calls (ToolSearch, `make_list_files`, `make_read_file`, edit, `make_check`, final answer),
10.7 s end to end. Core now puts the same file snapshot as the text protocol into a Make turn with
tools (`makeToolFilesContext`, limits `MAKE_TOOL_SNAPSHOT_LIMITS`: 20 KB per file, 40 KB total, no
snapshot above 60 files — a stand working copy) and tells the model that write tools already check
the file. The same edit is 3 calls (ToolSearch, `make_edit_file`, final), 8.9 s, $0.0018; the text
protocol is 1 call, 6.5–6.9 s, $0.0005–0.0012. The remaining gap is the ToolSearch round — the runner
defers MCP schemas in `toolOnly` runs — and the final answer call after the tool result.
- `VC_CHAT_TEXT_ONLY=true` suppresses workspace tools. A live transit can still relay
  the application's conversation file reader described below. The provider does
  not grant access to its machines or CLI tools.

**Right of the token.** The server flag alone opens the transit to nobody. Identity knows only the
access class of a token (`full`, `read`, `models`), so the right lives in Core: table
`model_token_grants`, keyed by the token `sid`. An administrator grants it with
`PUT /api/admin/model-tokens/:sid/tool-transit` and body `{"enabled": true}` (`false` revokes,
`GET` reads). Without the grant the socket is closed, `capabilities.toolTransit` is not announced and a
run with `transit` answers 403 `tool_transit_denied`; the application stays text-only. A grant given
later takes effect on the next reconnect of the application (15 s).

**Sessions and a changed provider.** A stand resumes CLI sessions only in turns with tools. A session
of a previous provider is unknown to the new runner: Codex answers `thread/resume failed`, Claude
`No conversation found`. Both are forgotten and the message is retried once on a fresh thread built
from the stored history (`isLostCodexThread`, `isLostClaudeSession` in `turns.ts`).

## Storage-backed chat attachments

Make `remote.image` first uses bytes attached to the current turn. For older
`storage:<space>/<path>` IDs from `make_attachments_list`, the live remote file
token binds the user and conversation. Core rechecks conversation ownership,
tenant and Storage scope via `chatFileTarget`, then reads original bytes within
the 10 MiB Make limit and detects the image format by signature. A Storage ID
never falls through to machine file lookup, including on access failure.

With Storage and a working tool channel, Chat/Required gets a fresh grant on
`historyMcpUrl` even for an empty conversation. The inventory includes
`chat_files_list`, `chat_files_read`, `chat_files_write` and `chat_image_generate`.
Chat uses the selected turn client for a separate, accounted text-only drawing
request. The Core image generator renders static SVG to PNG with Sharp without
granting shell access or enabling Image Studio in a minimal deployment.
The model sees conversation-scoped paths. Assistant messages persist Storage
references and metadata, including generated origin, without file bytes.
New uploads and generated files use the virtual space `conversation:<encoded ID>`
and a category-relative address such as `attachments/photo.png` or
`artifacts/report.txt`. The output name is the basename. Keep the full relative
path for tool reads. Manual and AI titles change the display label only.
Migration moves old title and `chat-<id>` folders to the machine-relative layout.
Core resolves historic addresses through the owner's layout journal. During layout
migration it repairs messages and chat_uploads together, including queued messages,
and refreshes the upload cache. Report mode skips writes. Unresolved references
are counted and left untouched. A matching filename or title alone is insufficient.
The model needs either a tool grant or a runner supporting visual inputs to inspect
the image. A text-only request without these capabilities cannot read the pixels.
Core rebuilds history and sends `sessionId: null`, `toolOnly: true` and
`executionDisabled: true`. Both CLI adapters attach the `history` MCP server from
`historyMcpUrl`; Claude explicitly auto-approves the four conversation-file tools
(including `chat_files_write` and `chat_image_generate`), while Codex applies its
approval policy to the MCP server rather than maintaining a parallel tool-name
list. Core's per-turn grant remains the authority that decides which history tools
are actually advertised.
Small text uploads can also appear inline. Other
stored files are described by metadata and opened on demand. The tool returns
UTF-8 ranges or an MCP image block from a Storage preview. Document previews
cover only the first page. See [limits and authorization](server-internals.md#core-file-storage).

For a model API consumer without transit, Core can send up to four JPEG visual
inputs through `attachments` when health advertises the selected provider in
`capabilities.inputImages`. Unsupported executors keep the text fallback.
Make and delegated turns are excluded from the conversation reader.

Module details: `llm-runner:README.md`

## Kanban run process ownership (SK-93)

Standalone Kanban model machine commands execute through Core's
`apps/server/src/mcp/remoteBashMcp.ts` (`/mcp/remote-bash`), which dispatches to
the selected agent via `registry.exec`. Process ownership therefore requires
coordinated Kanban and voiceAIChat/Core changes; changing only a Kanban MCP
implementation does not change this Core execution path. Kanban supplies `run`
and `stage` query parameters.
For canonical `projects/<project>/tasks/<task>` working directories on the
selected machine, Core wraps commands with `mcp/runProcesses.ts` after checking
the original command against policy and file-read restrictions. Ordinary chats,
shared production paths and explicitly selected other machines keep their
existing execution behavior.

The machine helper starts a new process session, records PID/PGID/start identity,
cwd and listening TCP ports in `<task>/.process-<runId>`, and retains background
children between model commands. Kanban owns stage/run cancellation and periodic
orphan sweeping; the wire/file protocol matches
`sislexa-kanban:apps/server/src/ci/runProcesses.ts`. Both repositories have real
process fixtures for port ownership, stage cleanup, cancellation, PID reuse,
orphan cwd discovery and SIGTERM-to-SIGKILL escalation.
Core's helper accepts `terminationGraceMs` in run scope and sweep options,
defaulting to 10000 ms. Its regression uses 200 ms with a real process that
records SIGTERM and exits by SIGKILL; production callers retain the default.

Gradle uses a per-run home with daemon disabled by default; Kotlin compilation
defaults to in-process. The helper only calls `gradlew --stop` against isolated
task Gradle homes. Core does not infer lifecycle closure or kill a foreign port
owner: Kanban's authoritative lifecycle checks admit cleanup.

The MCP wrapper uses `retain: true`: a completed shell command can leave its
background children alive for the next model command. A timeout or SIGTERM/SIGINT
to the helper still triggers cleanup; without `retain`, command completion also
triggers it. The outer agent execution timeout includes an extra 15 seconds for
cleanup. A missing stage is recorded as `model`. The recorded deadline is the
command timeout, not an independently resolved CI stage limit. See the
[temporary-cleanup process registry](features/ci-runner.md#temporary-cleanup-process-registry-sk-93)
for persisted ownership, sweep safety and diagnostics.


## Scoped historical journal verification

Core's remote MCP exposes `historical_evidence_verify(commandId)` through
`mcp/historicalEvidence.ts`. It reads exact original bytes internally and
returns only SHA256, byte count, the provisioned expected hash, comparison,
run/command IDs and observation time. A mismatch is an MCP error even though
the digest was successfully computed. It never returns journal text, source
identifiers, credentials or raw adapter errors.

`BuildOptions.historicalEvidence` is an optional trusted adapter, not a new
permission issuer. Its `resolveRun` must resolve an existing active run capability
and current per-command grants; `readJournal` supplies an immutable commissioned
source as a byte stream. The server-provided remote MCP URL carries that
capability in `evidence`; tool arguments accept only a command UUID, never a path,
machine, grant or expected hash. Core checks the grant against the URL's project,
agent and exact cwd, its expiry, and current `db.projects.getProject` access.
It rechecks authority and the source binding after reading and withholds the
digest if they changed. Streams exceeding 8 MiB are closed without a digest.
There is no filesystem or shell fallback and no change to ordinary remote roots.

No production source adapter or capability producer is commissioned by this
change. With no adapter the operation returns `source_unavailable`; invalid
scope is denied before a source read. Connecting historical originals remains
a separate integration prerequisite. The tests use synthetic bytes and do not
confirm historical hashes from task descriptions.

### Remote MCP file roots and retained operator materials

For a bound [machine stand](machines.md#local-stands-in-chat), subsequent
workspace turns use its folder as the remote MCP `cwd`. The chat prompt
includes the stand identifiers and instructions for discovery and attachment.
An unavailable bound machine disables remote execution for that turn.

The ordinary remote file tools resolve relative paths under the turn `cwd`.
An absolute path is accepted only when it is inside that `cwd` or one of the
explicit absolute `root` grants carried by the MCP URL; `remotePath` rejects
other paths and parent traversal. Selecting another project machine changes the
effective cwd to that machine's configured project directory, but does not add
an arbitrary host-filesystem root. This boundary is implemented in
`apps/server/src/mcp/remoteBashMcp.ts`.

An operator conversation of a project works in several checkouts at once. For it `turns.ts` adds
`repos=<host>/<account>` from the project's Git URL (never for other modes or delegated turns). Then
`read`, `grep` and `edit` also accept an absolute path outside the roots when `mcp/projectCheckout.ts`
confirms on the machine that the nearest existing folder is inside a Git work tree whose `origin`
belongs to that account. Clones and worktrees of every repository of the account qualify; other
folders, foreign repositories, symbolic links and `.git` do not. `edit` stays refused in plan mode.
Elsewhere the refusal text says that consent in the chat does not extend the list and that the user
changes the working folder in the chat settings.

Consequently, the bridge cannot retrieve retained operator files outside the
turn roots merely because their absolute path is known. The hash-only
`historical_evidence_verify` path described above is not a material export:
it returns verification metadata and never returns scenario or configuration
bytes. Core exposes no fallback in these paths that copies an operator bundle
into a task checkout.

For SISL-771 (run `4fec4aaf-3645-4c71-9059-97c34501f71c`), the values
`c93b8b72d269858971335166311ca47d8ea2e3ccc0b1c7b548c4239ea2655f23` for command
`c8855c44-89ff-4716-878d-5f8fb2126681` and
`00e1a74178882690bf78e1b6d4fedd18f81ab32657f7e5bb65e0a79a913a6562` for command
`020ee9a2-c0ef-44af-96cc-0a75a0e6508b` remain task-card claims, not observed
hashes. The implemented boundary makes an independent hash-only check possible
once an existing run capability and immutable sources are commissioned; it does
not by itself make either original available or validate either value.

## Independent runner boundary

Runner 0.3.8 already provides master-only
`GET /v1/admin/lifecycle?details=true`: its `runs` members and `activeRuns`
come from the same RunManager snapshot. Member metadata includes run ID,
provider kind, accounting presence, start time, lifecycle phase and authenticated
caller category; it excludes prompts and credentials.

The SISL-766 Runner source fix starts its two-second output flush deadline at
child `exit`, rather than waiting for `close` (which can be held by a
descendant's inherited pipes). A real-child regression and accounted/unaccounted
tests cover removal from the aggregate, one-time finalization and lease release.
This fixes a reproduced lifecycle defect; it does not prove why the historical
Mailpit acceptance observed one member after settlement. That journey must be
repeated with member diagnostics on the fixed Runner composition.


Core consumes LLM Runner 0.3.13 from `sislex/llm-runner`. The `apps/llm-runner`
workspace, local CLI/profile wrappers and their internal suites are removed.
`RemoteLlmClient` executes turns; `RunnerFsClient` reads login state, history,
files and `/v1/mcp/servers` with the authenticated user namespace and configured
provider credential. Management requests have a ten-second deadline; SSE tails
keep their reconnect behavior. A Core instance without runner URLs can serve
other modules, but reports model execution unavailable and history/MCP as 503.
It never silently spawns a local CLI or seeds a credential profile.
With `VC_*_RUNNER_URL` ending in `/api/model-runner` (models of another installation) the MCP list is
empty without a request: that API lends models only.

New Core-owned outputs are stored under `user-files/<base64url-user>`. Existing
non-hidden profile outputs and `.generated_images`/`.codex/generated_images`
remain readable under the same user, after realpath authorization. Hidden CLI
configuration and links into another user's directory remain inaccessible.
The public runner server export is a development-only consumer dependency used
for actual HTTP compatibility tests. CLI/history implementation tests run in the
runner repository; old paths in the historical sections below describe that
owner's original source layout.

## Scoped preview generation

The preview gateway removes caller-supplied user identity, cwd, MCP configuration and session continuation before forwarding generation.

## Модель вызывается как CLI, а не по API

выбор движка — настройка `llmProvider`, а разговор может
переопределить движок и модель через `conversations.llm_provider`/`llm_model`
(`null` — наследовать настройки). Исполнитель выбирается отдельно через `llmEngineId`
(разговор сильнее общих настроек); сервер проверяет роль/enabled/kind и при
подмене на доступный default пишет явное предупреждение в ответ. При выборе codex без клиента codex ход
откатывается на claude, и модель разговора тогда игнорируется).

Перед запуском `turns.ts` применяет персональный deny-list
`user_llm_access` к обоим provider: запрещённый provider заменяется первым
доступным, а запрещённая модель — первой доступной моделью выбранного provider.
При отсутствии доступной пары ход не запускается; каждую подмену или отсутствие
доступа сервер сообщает в чат. Правила выбора живут в
`packages/shared/src/llmAccess.ts`, а не в роли пользователя.

**Меню моделей повторяет меню самих CLI** (`CLAUDE_MODELS` / `CODEX_MODELS` в
`packages/shared/src/types.ts`). В общих настройках отдельный раздел «LLM» монтирует
`LlmSettingsEditor` с текущими `llmEngineId`, `llmProvider` и моделью выбранного
провайдера; изменения редактора преобразуются в существующий `Partial<Settings>`
и сохраняются тем же `onChange`. Маршрут `/settings/llm` открывает этот раздел
напрямую, а неполный или неизвестный маршрут общих настроек нормализуется к нему.
Из общего каталога и с фильтрацией через `llm:access` строятся пользовательские
селекторы чата и CI-компонентов. Пользовательская REST-точка AI-помощника
`POST /api/prompt/suggest` удалена; старые `aiAssist*` поля настроек читаются
совместимо, но раздел настроек, кнопка и клиентские actions помощника отсутствуют.
`ConversationSettings` редактирует LLM-переопределение конкретного разговора на адресуемой вкладке `/chat/:id/settings/general`: общий `LlmSettingsEditor` показывает исполнитель, провайдер и модель, а `showEngine` сохраняет видимость селектора даже при пустом каталоге персональных engine. Изменение записывает `llmEngineId`, `llmProvider` и `llmModel` только в разговор. Сброс выключает override и при сохранении передаёт для всех трёх полей `null`; это возвращает динамическое наследование эффективных проектных/пользовательских настроек. Вкладка `/chat/:id/settings/context` содержит `ContextInspector`, а legacy `/chat/:id/context` заменяется этим каноническим адресом. У
Claude there is no `default` item since 2026-12-27: the owner requires an explicit choice (the alias resolved to a model
that the menu could not name). `Settings.model` starts empty, `normalizeClaudeModel` reads the old `default` and unknown
values as `''`, `clampModel`/`deploymentModel` return `null` for a missing choice, and a chat turn answers «Выберите модель»
without calling the runner. A CI run without a model still uses `DEFAULT_CI_CLAUDE_MODEL`. The Claude items are
the 15 versions of the Claude CLI menu (owner, 2026-12-27): Opus 5.6, 5.5, 5, 4.8, 4.7, 4.6; Fable 5.2, 5.1, 5;
Sonnet 5.6, 5.5, 5, 4.6; Haiku 5.5, 4.5. The older setting keys `opus[1m]`, `fable`, `sonnet` and `haiku` stay the IDs of
the newest versions, and `ClaudeModelInfo.cliId` holds the exact name; the other IDs are exact names themselves.
`claudeModelAlias` returns the exact name, so the runner never picks a version by a family alias, and a turn adds a warning
when the runner reports another version. The current Codex catalog
is `gpt-6.2-sol`, `gpt-6.3-astra`, `gpt-6.2-astra`, `gpt-6.1-terra`, `gpt-6.1-sol`,
`gpt-6-astra`, `gpt-6-sol`, `gpt-6-luna`, `gpt-5.6-luna`; `gpt-5.6-sol` and `gpt-5.6-terra` left the catalog on 2026-12-27
(their prices stay for old conversations, a saved choice falls back to the first allowed model); the first entry is `DEFAULT_CODEX_MODEL`. `gpt-5.5` is no longer
selectable; `gpt-6.3-astra` needs Codex CLI 0.177.3 (runner 0.3.14 or newer).
The last catalog entry, `gemma-4-31b`, is not an OpenAI model: runner 0.3.16 maps this alias
(`VC_M5_MODELS`) to Gemma 4 31B served by Ollama on our machine m5 and runs it through the same
Codex CLI, so tools, MCP servers and sessions work as for other Codex models. Its price row is
zero and its context window is 131 072 tokens. Since runner 0.3.18 the same alias is also the last
`CLAUDE_MODELS` entry: Claude Code talks to the Anthropic Messages protocol of the same endpoint,
sends a far shorter chat prompt (about 1,100 tokens against 7,400 through Codex) and streams the
answer natively; production lists it as `claude:gemma-4-31b`. The alias has no colon because `VC_CHAT_MODELS`
entries are `provider:model`; production must list `codex:gemma-4-31b` there.
A third entry, `claude:gemma-4-31b-direct` (runner 0.3.19, `VC_M5_DIRECT_MODELS`), skips both CLIs: the
runner calls Ollama itself with thinking off and keeps the MCP tool loop for the servers Core passes.
It reports no session id, so Core sends the whole history every turn. Menu labels tell the three
variants apart: through Codex, through Claude, direct.
The pure `chatModelMenu` projection treats a chat as new only when
`messageCount === 0`. Its top level contains available `CODEX_MODELS`,
«Скорость работы» and «Модели» with available `CLAUDE_MODELS`. После появления сообщения верхний уровень содержит текущую модель,
«Скорость работы» и «Все модели» с объединённым каталогом Claude и Codex.
Текущая модель и выбранная скорость отображаются статичным блоком
«Выбранная модель»: он показывает модель и подпись «Скорость: …», не является
действием и не получает фокус; выбор доступной модели выполняется только в
«Все модели». После выбора скорости меню сразу отражает новое значение и
галочку, пока сервер сохраняет настройку. Оба каталога фильтруются персональным
`llm:access`; допустимая legacy-модель сохраняется в полном каталоге. Выбор строки сохраняет provider/model
разговора и сразу меняет заголовок контрола.

2026-12-23: five more direct entries of the same kind for the comparison of local models —
`gemma-4-26b-a4b-direct`, `gemma-4-12b-direct`, `gemma-4-31b-mlx-direct`, `qwen-3.6-35b-a3b-direct`,
`gpt-oss-20b-direct` (zero price, context window 131 072). Each needs its alias in the runner's
`VC_M5_DIRECT_MODELS` and its id in production `VC_CHAT_MODELS`; without them Core answers with another
model. The laboratory puts every `*-direct` and Gemma model into the local lane (one run at a time) and an
experiment may raise it with `localParallel` (1–16) to measure parallel load on m5.

«Скорость работы» раскрывает список непосредственно под своей строкой меню;
«Все модели» следует за раскрытым списком. Скорость — одиночный выбор
`reasoningEffort=low|medium|high|xhigh|max`, а `deepThinking` — независимый
переключатель, поэтому одно значение не сбрасывает другое. Оба входят в
`LlmRequest`.

Старые значения из БД/настроек не ломают ход: `normalizeClaudeModel` тянет их к пункту меню по
префиксу алиаса (`opus`, `opus-4.5` → `opus[1m]`; неизвестное → `default`), а
`turns.ts` нормализует Claude до проверки персонального доступа. For Codex, `deploymentModel` / shared `clampModel` resolve stale or empty saved
account/conversation models to the first allowed catalog entry before dispatch.
Old deny-list entries do not make a removed model selectable. No allowed model
means no turn. Unknown model IDs in `VC_CHAT_MODELS` are skipped with a warning;
malformed entries still fail validation. An explicit policy reduced to an empty
list stays closed instead of silently enabling the full catalog.

`contextUsage.ts` assigns 500,000 tokens to `gpt-6.2-sol`, `gpt-6.1-terra`
and `gpt-6.1-sol`; other GPT-6 / GPT-5.6 models use 272,000.
`pricing.ts` and `db/schema.ts` include Standard short/long rates for
`gpt-6.3-astra`, `gpt-6.2-astra`, `gpt-6.2-sol`, `gpt-6.1-terra`
and the revised `gpt-5.6-sol` rates dated 2026-12-12. PostgreSQL derives its seed
from the same schema. The shared startup migration
`codex_standard_prices_20261212` updates GPT-5.6 Sol only when all old base
rates, tiers, source and timestamps still match the original seed. Missing rows
are inserted by the schema; administrator overrides survive startup.

Дефолты новых пользователей — `DEFAULT_SETTINGS.model = 'default'` и
`codexModel = DEFAULT_CODEX_MODEL`, то есть первый пункт каждого меню. Доступ
к `opus[1m]`, `fable` и любой модели Codex больше не выводится из роли: его
задаёт только персональный deny-list. У CI своя константа
`DEFAULT_CI_CLAUDE_MODEL = 'opus'` (`packages/shared/src/ci.ts`), и она
намеренно осталась прежней: ран отдаёт `ci_runs.llm_model` в `--model` без
нормализации (`modelFor` в `ci/modelHooks.ts`). В меню его нет, поэтому селекты дорисовывают такую
модель отдельным пунктом — см. [features/ci-runner.md](features/ci-runner.md).

The `LlmRequest`/`LlmClient` contract is in `packages/shared/src/llm.ts`.
Запрос следующего хода содержит provider-neutral
`reasoningEffort` (`low|medium|high|xhigh|max`) и независимый `deepThinking`;
Core фиксирует оба значения до старта хода и передаёт исполнителю.
`apps/server/src/claude/types.ts` остался реэкспортом общего контракта.

**Одноразовые вызовы без разговора** идут через `LlmClient.send` с `sessionId: null`, `permissionMode: 'plan'`,
`executionDisabled: true` и ждут единственный `onDone`. Бывший пользовательский помощник формулировки больше не
регистрируется сервером: `POST /api/prompt/suggest` отвечает 404. База знаний модели не вызывает.

**Public text-only auxiliary boundary.** With trusted server configuration
`VC_CHAT_TEXT_ONLY=true`, Core does not construct the conversation-summary service. Knowledge base search
never calls a model in any configuration.
Previously stored summaries remain readable. Explicit summary refresh returns
its existing 503 unavailable response; the automatic forty-message threshold
cannot dispatch a summary model. Project research, image retouch, Image Studio
Core generation (including internal RPC), and both Codex/upstream Anthropic
gateway transports reject model execution with 503. REST research/retouch and
the gateway reject before body parsing or external work. Request fields cannot
re-enable these paths. This deliberately disables auxiliary model features until
they have their own Billing admission and model-policy integration; it does not
estimate or manufacture charges. Without the trusted text-only flag, existing
auxiliary behavior is retained. Prompt suggestions remain unregistered (404).

Статус входа обоих CLI сервер отдаёт на `/api/auth/status`, но сам уже не
читает локальный `HOME`: при настроенном исполнителе `routes/rest.ts` получает
снимок через `RunnerFsClient.authStatus()` (`GET /v1/auth/status?userId=...`).
Если Claude и Codex живут на разных исполнителях, клиент сшивает ответ из двух
половин.

Сервер хранит единое per-user состояние: `/api/auth/status` читает его же, а при
каждом подключении `/ws` отправляется полный кадр
`{ t: 'auth.status', v: 1, status }`. Содержательно равные результаты
дедуплицируются; подтверждённая auth-ошибка реального хода немедленно меняет
соответствующий provider и рассылается клиентам. Reconnect получает новый полный
снимок, история не воспроизводится. UI инициализирует и обновляет статус этими
кадрами; периодического polling `/api/auth/status` нет, HTTP-маршрут сохранён для
диагностики и обратной совместимости.

## Исполнитель по HTTP (`RemoteLlmClient`)

Движок не обязан жить рядом с сервером. Если задан адрес контейнера-исполнителя,
`buildServer` вместо `ClaudeCli`/`CodexCli` собирает `RemoteLlmClient`
(`apps/server/src/llm/remoteClient.ts`): он открывает `POST /v1/run` (тело —
`LlmRunBody` из `packages/shared`: поля `LlmRequest` ПЛОСКО плюс `kind` и `runId`)
и читает NDJSON-конверты `{t:'out'|'err', s}` / `{t:'exit', code}`. Строки `out` — сырой
stdout CLI, поэтому разбор stream-json/JSONL, usage и `session_id` остаются на
сервере: `turns.ts`, CI-раннер и парсеры `packages/shared` не отличают удалённый
ход от локального.

`LlmRequest.attachments` carries file bytes together with the authoritative
`serverPath` used in the prompt. A producer must mention the exact
`serverPath` in its prompt; `runnerName` alone does not create a path that the
model can discover.

Общее место разбора — `llm/sinks.ts`: приёмник строк (`createClaudeSink` /
`createCodexSink`) отделён от способа их получить, им пользуется `RemoteLlmClient`. Там же живут `describeClaudeExit` /
`describeCodexExit`, накопление usage и единичный финал `onDone|onError`.
Заводишь новый транспорт — кормишь тот же приёмник, а не копируешь `switch` по
событиям.

`runId` рана генерирует СЕРВЕР до запроса: иначе отмену до первого байта ответа
некуда адресовать. `LlmHandle.cancel()` шлёт `DELETE /v1/run/:id` и рвёт поток.

`RemoteLlmClient` распознаёт только точную пару
HTTP 409 + `error=codex_thread_in_use` и отдаёт через существующий `onError`
фиксированную безопасную подсказку дождаться завершения, остановить текущий ход
либо сбросить сессию; произвольные детали тела в неё не попадают.

### Форму тела `/v1/run` держит только `packages/shared`

`apps/server/src/llm/protocol.ts` — тонкий адаптер: `RunnerRunBody` = `LlmRunBody`,
`parseRunnerLine` = `parseLlmRunFrame`, пути из `LLM_RUNNER`. Своих определений там
быть не должно. Пока они были (клиент слал конверт `{id, kind, request}`, а
`badRequest` исполнителя валидировал `prompt`/`model`/`kind` на верхнем уровне),
ходы не запускались вообще: `400 {"error":"bad_request","message":"prompt обязателен"}`
на каждое сообщение обоим движкам. Ни typecheck, ни тесты этого не видели — фейковый
исполнитель в тесте повторял форму за клиентом.

Вторая осечка того же чека `badRequest`: он требовал непустую `model`. У codex она
пустая штатно (`settings.codexModel` по умолчанию `''`, `codexInvocation` тогда не
добавляет `-m`, модель берётся из `config.toml` CLI), и каждый ход codex через
удалённого исполнителя падал в `400 model обязательна`. Локальный `spawn` этой
проверки не имел, поэтому баг вылезал только при настроенном `VC_LLM_RUNNER_URL`.
Теперь `model` обязательна только для `claude` (его `claudeArgs` пушит `--model`
всегда). Тем же чеком отбивался gateway: `apps/server/src/anthropic/gateway.ts` шлёт
codex `model: ''` намеренно.

Отсюда правило: контракт «сервер ↔ исполнитель» проверяется против НАСТОЯЩЕГО
`buildRunner` (`apps/server/src/llm/runnerContract.test.ts` поднимает его с
подменённым `RunManager` — spawn CLI не нужен, а валидация тела, Bearer и адресация
`DELETE /v1/run/:id` настоящие). Фейковый HTTP-сервер годится только для проверок
поведения потока (мусор в NDJSON, обрывы, таймауты).

Ошибки транспорта переводятся в человеческий текст — аналог `describeSpawnError`,
а не сетевой стектрейс: `ECONNREFUSED` → «исполнитель недоступен… проверьте, что
контейнер запущен», 401/403 → «проверьте токен `VC_LLM_RUNNER_TOKEN`», обрыв
потока без `exit` → «соединение оборвалось до конца ответа — ход остановлен»
(ход обязан закрыться, иначе он висит до перезапуска сервера).

Core chat startup (SISL-985) has two deadlines in `apps/server/src/turns.ts`.
After queue admission, model resolution, file and context preparation, KB status
and pre-dispatch history reads share a 90-second budget. A timed-out dependency
cannot resume dispatch. After `send`, ordinary turns allow 90 seconds for the
first session, init, activity, usage or delta event. Completion, error and stop
also clear the timer. Staged Make flows manage child deadlines separately.
HTTP headers end the transport connect timeout in `llm/remoteClient.ts` but
do not confirm CLI startup. A silent run is cancelled via its handle. Core logs
`[turns]` with `conversationId`, `turnId`, stage and timeout and sends
`claude.error` to the chat. The deadline does not limit subsequent reasoning.

The runner sends a blank NDJSON line every 15 seconds while a run is open
(`DEFAULT_HEARTBEAT_MS` in `apps/llm-runner/src/run/rawRun.ts`). This keeps the
HTTP response body active when the CLI produces no stdout/stderr, avoiding a
body inactivity timeout during long reasoning or tool calls. Existing
`parseLlmRunFrame` clients ignore blank lines, so heartbeats do not become model
output, usage, or completion events. The interval stops on completion, process
error, or client disconnect. A blocked heartbeat write arms the existing orphan
timer; further heartbeats pause until drain and cannot postpone that deadline.
Cancellation still sends SIGTERM/SIGKILL and closes the stream after CLI exit.
Tests cover ten minutes of silent Claude/Codex output, actual HTTP keepalive
bytes, backpressure, disconnect, errors, and cancellation without spawning a CLI.

Env (реестра исполнителей пока нет, срез 2 плана `docs/plans/llm-runners.md`):
`VC_LLM_RUNNER_URL` — общий адрес, `VC_LLM_RUNNER_CLAUDE_URL` /
`VC_LLM_RUNNER_CODEX_URL` — переопределение по движку, `VC_LLM_RUNNER_TOKEN` —
Bearer, `VC_LLM_RUNNER_TIMEOUT_MS` — ожидание заголовков `/v1/run` (сам ход не
ограничен). Эти переменные читает `config.ts`, а решение «remote или локальный
spawn» принимается в `buildServer()`. Не задано — сервер работает как раньше,
через `spawn`.

### Local Make with a server-hosted model runner

For browser QA, run core with embedded Make, an isolated `VC_DATA_DIR`, and a
free loopback port. Build the product frontends and web shell first. Forward a
local port over SSH to the remote runner container's port 8790, then set
`VC_LLM_RUNNER_URL` and `VC_LLM_RUNNER_TOKEN` for the local core. Read the runner
credential privately; it is separate from the browser user's login password.
This keeps conversations and workshop files local while the CLI runs remotely.

The connection must work in both directions. In embedded mode, `server.ts`
builds the Make MCP URL from `VC_MCP_PUBLIC_BASE`; `VC_MAKE_MCP_PUBLIC_BASE` is
used by remote Make mode. Verify `/api/health` from inside the runner at the
callback base before sending a model prompt. A healthy `/v1/health` in the
forward direction alone does not prove that the model can read or edit Make
files. An unreachable callback can produce an ordinary model answer saying
that Make tools are unavailable.

In the September 11 local QA setup, a callback listener on the Docker host's
bridge address timed out from the runner container. A working alternative was
an SSH reverse Unix-socket forward to the local core, plus a temporary Python
TCP-to-Unix-socket relay launched with `nsenter -t <runner-pid> -n`. The relay
listened on loopback inside the runner network namespace while retaining the
host filesystem namespace containing the SSH socket. Its loopback URL became
`VC_MCP_PUBLIC_BASE`. No firewall or production service configuration change
was needed. Discover the current container IP and PID at launch, keep relay
ports distinct from service ports, and stop the relay/tunnel when the local
test instance is no longer needed.

## Разбор потока

### Session cost and summary reset

Shared `threadCost.ts` defines `ConversationThreadCost`, reset request/response,
`ThreadResetMode`, default thresholds, and the pure cost calculation.
`GET /api/conversations/:id/thread-cost` reads scalar usage fields through
`chat.threadTurnCosts`, filtered by provider and the active session id. It never
loads the message history or activity/request payloads. Core persists the raw
provider session id as `TurnMeta.sessionId` for both providers; old Codex replies
can use `codexThreadUsage.sessionId`. Old Claude replies without a session id
cannot be reliably assigned to a thread and are excluded. A reply enters the
measurement when at least one of `inputTokens` or `cacheReadTokens` is present;
missing fields in such a row are normalized to zero. A reply with neither field
is skipped, so it cannot replace the last measured cost or lower its reset
recommendation. Explicitly measured zero input remains a valid sample.

The baseline averages the first up to three measured turns, adding
`inputTokens + cacheReadTokens`. With no measured replies, it estimates tokens
from enabled chat instructions, the stored summary and the latest user message
at four characters per token; estimated duration is zero. Inactive sessions
have null last/baseline/extra and recommend `ok`. Extra values are signed deltas;
percentages use the baseline and return zero for a zero denominator.
Recommendations use the last turn's absolute input including cache:
`consider` at 300,000 and `reset` at 1,000,000 tokens.
`VC_THREAD_RESET_CONSIDER_TOKENS` and `VC_THREAD_RESET_RESET_TOKENS` override these
with positive integers. Reversed thresholds fall back to defaults.

`POST /api/conversations/:id/thread-reset` accepts `{ summarize?: boolean }`
(default true) and returns `{ ok: true, summary }`. The turn manager excludes
active, preparing and saving turns with HTTP 409 `turn_active`, and holds
admission while refreshing the existing summary service and clearing the
session/context usage. Summary failures never produce 503: after refresh, any
uncovered published messages are saved as a deterministic fallback summary.
This includes an unavailable service, thrown error, null result or a background
run covering an older boundary. The fallback retains up to 4,000 characters of
prior summary plus newest-first message excerpts (2,000 characters each), capped
at 12,000 characters total, and advances the boundary to the last pending message.
The optional shared `summary.source: 'fallback'` is persisted in
`conversations.summary_source` and returned through REST/WS for degraded-summary
UI. A missing conversation remains 404; turn admission still returns 409.
`summarize: false` skips refresh. The next turn uses the existing bounded
cold-start history with the summary. Stored history is preserved.
The compatibility route `POST /api/conversations/:id/thread/reset`
(`REST.conversationThreadResetLegacy`) retains its `Conversation` response and
skips summary refresh, as published clients expect. It uses the same admission
lock and rejects active turns with 409.

Canonical conversation settings persist `threadReset: off | hint | auto`,
default `hint`. Only `auto` resets before a turn when cost recommends `reset`;
a summary failure uses the same fallback and allows queued work to continue.
Resets append a visible system note, “Тред сброшен: было N токенов на ход”, and
publish existing `chat.message` / `chat.conversation` frames.
Clients should refetch cost on opening a conversation and after `claude.done`;
no new WS frame is required. Core UI is a separate owner and can hide its
indicator on 404 until this Core contract is deployed.

Make conversations also roll over automatically, independent of `threadReset`: before a turn, when
the context of the latest completed turn (`contextUsage.usedTokens`, the input of its last model call)
reaches `VC_MAKE_THREAD_ROLLOVER_TOKENS` (default 90 000; `0` turns it off), Core summarises the
conversation, clears the provider thread and starts a fresh one. Above 100k input tokens Haiku bills the
long-context rate, and every call of a long thread re-reads and re-writes its whole cache there (a Make
turn at 106k cost $0.11 instead of ~$0.02). The note reads “Начат новый тред: контекст беседы превысил
N тыс. токенов, предыдущее сохранено в сводке.” A cold Make start with a summary takes only the messages
after `summary.coversUntilMessageId`, keeping at least the last four verbatim, plus the summary and the
project file snapshot; other conversations keep the whole bounded history.


`packages/shared/src/streamJson.ts` — построчный парсер stream-json:
`session` (session_id + окружение хода), `delta` (текстовый дельта-токен),
`result` (итог + метаданные хода), `ignore`. Рядом —
`parseStreamJsonActivity`: **параллельный** разбор той же строки в
`ClaudeLogEntry` (Bash/Read/Edit, thinking, модель, режим, сырой JSON) для режима
консоли. Два парсера намеренно независимы: поток токенов не должен ломаться из-за
изменений в активности. Для codex — `codexStream.ts`.

Usage нормализуется в `TurnUsage` и рассылается как `claude.usage`. Claude CLI
отдаёт промежуточные usage-снапшоты, поэтому его счётчик растёт во время ответа.
`codex exec --json` отдаёт input/output/cached только в `turn.completed`:
`CodexCli`/`sinks.ts` проводят этот итог через `onUsage` перед `onDone`, а
`TurnManager` подмешивает последний usage-снапшот в сохраняемый `TurnMeta`.

**`usage` в `turn.completed` у Codex — накопительный итог всего треда, а не
хода.** В исходниках Codex CLI (`event_processor_with_jsonl_output.rs`) кадр
собирается из `ThreadTokenUsage.total`, а не `.last`; при `codex exec resume`
итог продолжает расти с прошлых ходов, `input_tokens` включает
`cached_input_tokens`. До 13.09.2026 сервер записывал эти числа как расход
сообщения: каждый ответ выглядел дороже предыдущего (ответ «Принято» из одного
вызова модели показывал +54k входа), а стоимость беседы росла квадратично
($85 в сайдбаре при реальных ≈$9). Теперь `codexStream.ts` дублирует сырые
итоги в `TurnMeta.codexThreadUsage`, а `TurnManager` перед ходом читает
`chat.lastCodexThreadUsage(conversationId)` (итоги последнего оценённого
ответа беседы) и через `codexTurnUsage` (`packages/shared/src/codexUsage.ts`)
пишет в `inputTokens/outputTokens/cacheReadTokens/cacheCreationTokens` разницу
— и в живой счётчик `claude.usage`, и в сохраняемую мету. Другой id треда или
уменьшившийся счётчик означают новый тред: тогда расходом считается сам итог.
`inputTokens` при этом приводится к единой семантике «вход без кэша», как у
Claude и как ждёт `estimateCostUsd`; SQL сайдбара/отчёта кэш больше не вычитает.
Старые ответы переписаны разово при старте (`runOnce('codex_thread_usage_v2')`
→ `chat.migrateCodexThreadUsage()`, оба бэкенда): по порядку сообщений беседы,
идемпотентно — ответы с `codexThreadUsage` не трогаются. **Мета читается по
одному сообщению**, а не одним `SELECT`: в `meta` лежит вся активность хода
(на проде 3.2k ответов Codex, ~500 МБ меты, один ответ до 12 МБ), а ядро живёт с
кучей ~512 МБ — первая версия (релиз 0.1.304, 14.09.2026) читала всё разом и
роняла ядро heap-OOM через 4 с после старта, до `/api/health`; ключ `v1` на
проде помечен выполненным вручную, чтобы остановить цикл рестартов, поэтому в
коде ключ `v2`. То же правило у `lastCodexThreadUsage`: сначала id, потом мета. В CI тот же расчёт
делает `codexRunTurnSpend` в `modelHooks.ts` с базой в памяти по id рана:
после рестарта сервера первый ход продолженного рана запишется целым итогом
треда (редкий перекос вверх, виден в отчёте как всплеск).

`session_id` сохраняется в `conversations.claude_session_id`: следующий ход идёт
с `--resume`, поэтому в промпт кладётся только новая реплика (`buildPrompt`), а
не вся история. Полная история собирается `buildConversationPrompt` — когда
сессии CLI нет (новый разговор, потерянная сессия).

## Ход модели (`turns.ts`)

`prompt/builtinItems.ts` pins the selected built-in tool descriptions for the attempt. MCP registration resolves `builtinSet` against that in-memory set. Missing sets and revision zero use the original tool description.

**Запись этапов хода.** Контракт — `packages/shared/src/turnStages.ts`.
В `apps/server/src/turns.ts` сборщик `TurnStages` наблюдает за существующим ходом.
The dispatcher stage is `skipped` when neither selection path runs.
With `dispatcher.enabled` and `dispatcher.fastRouting` both true, local rules
complete the stage with `method: keyword` and no dispatcher model call.
`decision.routing.next` distinguishes a direct answer, scenario execution,
clarification and planning. Clarification and planning add instructions to
the answer prompt. The model dispatcher remains the default for eligible requests.

Сборка измеряет размер
текста запроса и системной инструкции в байтах UTF-8. Инструменты учитываются
по событиям `onActivity`, пары связываются по `toolUseId`. Если сопоставить
результат нельзя и нет события завершения, при обычном завершении хода этап получает
`tool_failed`. При остановке открытые инструменты получают `cancelled`. Сводка записывается только при вызове клиента в
`conversationSummary.ts`, запасной исполнитель получает следующий номер попытки.
Порядок определяется началом этапа. В таблице `turn_stages` отдельно от
`error_reason` сохраняется `error_message` после `redact()` (до 2048 символов).
Маршрут этапов не выдаёт текст ошибки провайдера.
Ключ — `(turn_id, stage_id, attempt)`. Ошибка записи не прерывает ход.

Владельцу доступен `GET /api/conversations/:id/turns/:turnId/stages`.
Вместо идентификатора можно передать `latest` для последнего записанного хода
по времени его начала. Ответ — `{ turnId, stages, limits }`, при пустой истории
для `latest` — `{ turnId: null, stages: [] }`. Чужая беседа и отсутствующий
явно указанный ход возвращают 404. В выдаче только завершившиеся этапы.

**Попытки и восстановление.** `kind` обозначает тип этапа, `turnId` — ход,
`stageId` — этап внутри хода. Автоповтор сохраняет эти идентификаторы и повышает
`attempt`. Для сохранённого сообщения поле `resumeTurn` в нагрузке существующей
очереди переносит начало хода, выбор диспетчера и счётчики. При ручном повторе
после терминального сбоя создаётся новый ход. Решение принимает
`apps/server/src/turnRecovery.ts`. Тайм-аут модели и недоступность исполнителя
допускают повтор на свежем треде только без инструментов. Потеря открытого
потока (`connection_lost`) требует ручного решения. `switch_model` — рекомендация.
При потере сохранённой сессии проверка инструментов и лимитов действует так же.

`limits.configured` берётся из `config.ts` в начале хода. Значения по умолчанию
для `TURN_MAX_ATTEMPTS`, `TURN_MAX_DURATION_MS`, `TURN_MAX_TOOL_CALLS`,
`TURN_MAX_COST_USD` — 2 (включая первый запуск), 3600000, 500 и 100.
`limits.used` содержит attempts, durationMs, toolCalls и costUsd на момент записи.

В потоке Claude `llm/sinks.ts` помечает исходный `total_cost_usd` как
`claudeSessionCostUsd`. Core сохраняет его отдельно от расхода хода. Для
возобновлённой сессии `turns.ts` вычитает счётчик последнего ответа Claude
той же беседы и сессии. Для нового треда база равна нулю. Пропуск базы или
уменьшение счётчика даёт `null` в лимитах и неизвестную стоимость хода.
Дельта используется для проверки `maxCostUsd` и закреплённой статистики.
Стоимость остановленного запуска из `GET /v1/run/:id` относится к запуску.
После расчёта Core обновляет сообщение, лимиты отменённых этапов и статистику
без вычитания стоимости предыдущей сессии.

При исчерпании попыток `limits.stopReason` содержит `limit_reached`, а этап
сохраняет причину последнего сбоя. Для старых ходов без снимка лимитов возвращается null. Стоимость учитывается
по переданной сумме либо по доступной оценке токенов. Исполнитель сообщает
активность и расход асинхронно, поэтому остановка не отменяет уже понесённые расходы.

**Stage snapshots.** Core stores dispatcher input/selection, tool arguments/results
and model system/prompt, ordered UTF-8 block ranges, reported tools and response in
`turn_stage_snapshots`. The stage key cascades on deletion. The assembly model is
updated from client initialization and final model metadata. The contract is
`packages/shared/src/turnStageSnapshot.ts`. Offsets refer to the recorded request.
Tool names are null when the client provides no catalog. A composite Make request
represents the outer call and cannot replay its child calls.

**Private context.** The stored input and block offsets describe the request
before the optional [user memory supplement](server-internals.md#user-memory).
Core appends that supplement to a copy of the outgoing prompt. Stage replay
does not select new facts or recover them from the recorded prompt.
The model output can still repeat a fact. Selection records the turn ID
with each used revision. Suspending or forgetting the fact removes the
linked attempt and stage snapshots. Shared blobs survive while another
snapshot references them.

When memory is enabled, `withUserMemory` checks `useMemory` before selection.
The selection query filters excluded categories and facts whose effective
deadline has arrived. Turning off recording alone still permits selection.

`GET /api/conversations/:id/turns/:turnId/stages/:stageId/snapshot` returns
`{ snapshot }` for the owner, selecting the newest stored attempt unless
`?attempt=N` is specified. Missing, foreign and expired snapshots return 404.
Before persistence, `turnStageSnapshots.ts` applies the operator journal's
`redact` to content before truncation. It recognizes the journal's known token
formats only. Redacted and truncated snapshots have `replayable: false`.
Defaults are 262144 bytes per field (`VC_STAGE_SNAPSHOT_FIELD_BYTES`),
10485760 serialized bytes per conversation (`VC_STAGE_SNAPSHOT_CONVERSATION_BYTES`,
oldest first eviction), and 604800000 ms (`VC_STAGE_SNAPSHOT_TTL_MS`).
Expiry cleanup runs during reads and writes, at server startup and hourly.
These limits apply to the snapshot table, independently of message history.

**Turn diagnosis (Studio 12.2).** Tool observations inherit the active model
attempt. The snapshot records required mode instruction IDs in
`before.parameters.requiredItemIds`. The classifier compares them with the
block manifest sent to the model. The context inspector can list additional
items. Cold-start assembly reports dropped history or an oversized newest
message via `onTruncated`. The attempt records this as `historyTruncated`.
The storage flags `before.truncated` and `after.truncated` alone cannot
establish context overload. See [diagnosis and control runs](server-internals.md#instruction-laboratory-2026-12-23).

**Attempt snapshots (Studio 8.1).** `packages/shared/src/turnSnapshot.ts` defines
the contract. `GET /api/conversations/:id/turns/:turnId/snapshot?attempt=N`
returns `{before, after, attempt, complete}` for the conversation owner. Omit
the positive integer to read the newest stored attempt. A missing or expired
attempt returns 404 `snapshot_not_recorded`. The stages response lists
`attempts[].hasSnapshot` separately from summary retries. An open attempt has
`after: null`. A terminal failure can have a complete snapshot.

`turns.ts` starts the published history digest before dispatch and records the
model input before sending it. The snapshot contains content revisions,
the ordered block manifest, configured model and parameters, Core release
identifier, attachment IDs, sizes and SHA-256 digests. The catalog observation
uses the existing Core tools/list request. Names and the resolved model
reported at initialization belong to the result. `turnSnapshots.ts` masks
journal secrets, bounds tool excerpts and hashes their full masked results.
A failure before a model request can leave only partial assembly data.
Workspace changes compare relative paths, sizes and modification times of
two listings. Remote inventories require an explicit root. Sandbox listings
use the private run directory. Missing or bounded-out inventories have
`workspaceComplete: false`. There is no inferred deletion on a failed scan.

`GET …/snapshot/diff?attempt=N` compares with the current context and owned
uploads. `toolsBasis` distinguishes a live catalog, the most recent catalog
observed in the conversation after turn grants expire, and unavailable data.
An unknown comparison returns `toolsChanged: null`. No grant URL is stored
in the snapshot.

`db/repos/chat.ts` stores the two write-once phases in `turn_snapshots`.
`snapshot_refs` and `stage_snapshot_refs` share SHA-256 content in
`snapshot_blobs`. Expiry and quota cleanup retain content referenced by
either table. Attempt and stage quotas use the same configuration separately.
The replay lookup prefers an available attempt recipe, then reads the 8.4
record. Inline attachment prompts do not get an attempt recipe. Existing
stage checks for redaction, truncation and composite requests still apply.

`TurnManager` процесс-глобальный: ход привязан к разговору, живёт сквозь reconnect,
рассылает события всем подключённым клиентам этого пользователя и сам пишет
результат в БД. Клиент при подключении получает `claude.active` со списком
незакрытых ходов и накопленным частичным текстом — так восстанавливается стрим
после F5. Модель хода зажимается по роли пользователя (`clampModelForRole`).

The activity of a live turn is bounded as it will be stored (64 KB per entry), and a snapshot carries at most
about 1 MB of details (`activityBounds.ts`): every action stays listed, the oldest lose `raw` and `detail`.
Without the budget a turn full of screenshots held 75 MB (2026-12-30): each connection exceeded the 8 MB
socket limit, was dropped and came back, and the snapshots kept the production Core at 100 % CPU.

## Web tools in chat turns

Set both `VC_WEB_URL` (service origin) and `VC_WEB_TURN_SECRET` (the Web
service's `WEB_TURN_SECRET`) on Core. Both are required. The runner must
reach Core via its MCP public base and support `webMcpUrl` and
`nativeWebSearch`. No machine binding is needed. The `mcp-web` switch
also works in Required. Delegated runs receive no Web grant.

Core gives the runner an opaque grant for `/mcp/web?turn=…` and revokes
it on turn cleanup, which also aborts pending proxy/search work. Grant creation
and the proxy contract live in `apps/server/src/mcp/webMcp.ts`; turn assembly is
in `apps/server/src/turns.ts`. Only Core sends the signed W1 Bearer token to
`POST /mcp`. The token is `v1.payload.signature`, with base64url JSON
`{sub,cid,exp}` (user, conversation, Unix seconds one hour ahead) and
base64url HMAC-SHA256 of `v1.payload`. Required does not implicitly disable
`mcp-web`: this source remains a separate conversation switch and an explicit
disable still removes the grant. Thus Chat, Workspace and Required all use the
same grant path when configured, while missing service settings preserve the
former tool-free behavior. Page content and search results are untrusted data;
`turns.ts` injects that rule into every Web-enabled prompt.

The runner enables Claude WebSearch or live Codex search when
`nativeWebSearch` is set, including tool-only runs. The MCP catalog relays
`web_fetch` and `web_open` of the service (the service lists `web_open` only when its browser engine is
configured; the relay waits up to 60 s for it) and adds `web_search` only for `gemma-*`. W1 provides fetch;
Core implements Gemma search through Haiku with native search and no MCP, under
the caller's billing session. Its cost is added to the answer's `costUsd`.
The shared request fields and `webCost` frame are defined in
`packages/shared/src/llm.ts`; provider and consumer handling is in
`apps/server/src/routes/modelRunner.ts` and
`apps/server/src/llm/remoteClient.ts`.

A tool-only turn (Web tools in Chat, chat files) is sent in the `default` permission mode even when
Core would fall back to `plan` because no machine is selected: native CLI plan rejects every MCP call
(«Cannot call mcp__web__web_fetch while in plan mode»), and such a run has no local execution tools
to guard. A plan chosen by the user is kept (`toolOnlyPermissionMode` in `apps/server/src/turnGuards.ts`).
A turn of a temporary Studio project (`workspaceFor` in `apps/server/src/routes/studioWorkspace.ts`) is
tool-only for the same reason: it works only through `studio_read` and `studio_submit` of the history
server, and in native plan every Claude model failed the real-project scenarios with a missing report.

`VC_WEB_PER_TURN` (10) and `VC_WEB_PER_DAY` (100) cap MCP tool calls,
including failed attempts. Zero blocks calls. Discovery is free. The
daily counter in `web_daily_usage` is per user and resets at UTC midnight.
These counters do not cover the CLI's own native searches.

Minimal builds opt in with `SISLEXA_WEB=true` in the project .env or
environment. The saved `PUBLIC_MODEL_API_WEB` setting feeds
`VC_MODEL_API_WEB` in dev and Docker. The consumer sends
`webConversationId` through the existing space-token Model API. Production
Core constructs the grant for the authenticated token owner, independently
of tool transit; caller-supplied user identity, Web URL and native-search flag do
not determine provider authority. Gemma's Haiku intermediary is a separate
accounting operation for that same owner. Provider Core sends its cost in a
`webCost` NDJSON frame, and the consumer adds accepted finite positive frames to
the parent answer's displayed `costUsd`. Keep the signing secret on the provider.

## Make: инструменты `mcp__make__*`

Owner MCP calls in Make service-storage mode do not need a runner browser
session. The paired SM-47 Make/Core changes carry signed user/conversation
authority with the service credential; Core checks it before Storage ACLs.
Task-source scopes are not admitted as user-wide Storage authority. See
[Make MCP admission](data-auth.md#shared-service-rpc-and-mcp-deployment-profiles-b17).

У разговора `assistantKind: 'make'` ход получает `makeMcpUrl` (`turns.ts`: база `MAKE_MCP_PATH`
+ `conv` + `turn`; в режиме «План» — `&ro=1`). Раннеры подключают MCP-сервер `make`
(`claudeCli.ts`: allow-list `mcp__make__make_list_files|read_file|write_file|delete_file|rename_file|check`
+ системный хинт; `codexCli.ts`: `mcp_servers.make.url` + хинт в промпт). Текст хинта один —
`MAKE_ASSISTANT_HINT` в `@voicechat/shared/llm` (Codex без фразы «отвечай на языке пользователя»
отвечал по-английски; хинт также велит вызывать `make_check` после правок и использовать загруженные
пользователем файлы из `img/`; для React-проектов — импорты с расширением, компоненты в
`src/components/<Имя>.jsx` + `<Имя>.stories.jsx` в CSF, «работаем над одним компонентом» = править только его файлы). Хинт: проект — статический
сайт без сборки, `index.html` — точка входа, писать файлы целиком через `make_write_file`, превью
обновится само, полный код в ответ не вставлять. Из инструкций чата для Make сервер убирает
`taskLaunch` (правка проекта — и есть задача, спрашивать «завести задачу» бессмысленно) и `console`.
Сервер `apps/server/src/mcp/makeMcp.ts`: один снимок на ход (по `turn`) с подписью «До правок: «<первые 80
символов запроса>»» — текст приходит из `turns.ts` параметром `&note=` MCP-URL (без него — «До правок ассистента»),
после каждой мутации — `MakeHub.changed` → WS `make.changed` владельцу. **Авто-план для больших запросов** (п.20): `isBigMakeRequest(text)` из `@voicechat/shared/make` (редизайн/переделай/с
нуля/длиннее 600 символов; короткие «да/делай» — нет) переводит ход Make в `permissionMode: 'plan'` (make MCP с
`ro=1`) и добавляет в промпт раздел «Режим плана»: перечислить файлы и изменения, дождаться подтверждения.
Следующий запрос пользователя идёт обычным режимом. Явный `plan` пользователя не трогаем.
Инструмент `make_check`
(в allow-list раннеров) возвращает список проблем как ошибку инструмента — модели предлагается
вызывать его после правок вместо попыток открыть страницу браузером.

**Авто-проверка после записи (roadmap-2 п.1).** `make_write_file` после записи сам вызывает `workspaces.check` и дописывает в ответ инструмента блок «Замечания по файлу» — только по записанному пути (битые ссылки, ошибка компиляции jsx/tsx/ts с номером строки). Так модель видит ошибку до следующего шага и не зависит от того, вспомнит ли она про `make_check`; общий `make_check` по-прежнему нужен для проверки проекта целиком.

**Транзакции и патчи (roadmap-4 пп.1–2).** `make_apply_changes { files[], delete[] }` пишет несколько файлов разом (`MakeWorkspaces.applyChanges`): после записи запускается `check`, и если в любом из записанных файлов ошибка компиляции — все они возвращаются к прежнему содержимому (созданные удаляются, удалённые восстанавливаются), инструмент отвечает ошибкой «Изменения откачены». `make_edit_file { path, find, replace, all? }` (`editFile`) заменяет фрагмент: без `all` он должен встречаться ровно один раз (0 → `not_found`, >1 → `exists` с подсказкой расширить фрагмент). Хинт велит использовать патч для больших файлов и транзакцию для связанных правок; `make_write_file` остаётся для новых/маленьких файлов.


**Plan approvals and operator chats without a project (2026-12-20, `apps/server/src/turnGuards.ts`).** `isPlanConfirmation`
runs before `isBigMakeRequest`: the contract recognises approvals with `\b`, which JavaScript applies to ASCII letters
only, so "Да, выполнить полностью" was taken for a new big request and the plan could never be executed. A short
(<80 characters) message with an approval word no longer switches the turn to plan mode. An operator conversation
with no `projectId` gets `OPERATOR_WITHOUT_PROJECT_NOTE` as its board block: Kanban tools are scoped to the
conversation's project (`resolveKanbanScope` in Kanban returns null without one), so the model is told they are
absent and answers that the question needs a chat inside a project instead of guessing tool names in the shell.

**Режим вопроса (roadmap-4 п.4).** Если Make-разговор идёт в `plan` не из-за авто-плана (`isBigMakeRequest`), а по выбору пользователя, `turns.ts` добавляет хинт «## Режим вопроса» (ответь по существу, файлы не меняй, план не расписывай) вместо «Режима плана»; make MCP уходит с `ro=1`. В UI кнопка ❓ «Только спросить» в шапке Make (`askOnly`/`onAskOnlyChange`): `App` перед отправкой переключает разговор в «План» (`changeConversationMode`), а когда голосовое состояние возвращается в `idle`, восстанавливает прежний режим и сбрасывает переключатель.

**Настройки проекта Make (roadmap-4 пп.6–7).** `.make/notes.md` (заметки, ≤ 20 000 символов) и `.make/settings.json` (`mode: balanced|designer|developer`, `stack: html|html-js|react|angular`, `uiKit: none|bootstrap`) хранятся в каталоге проекта, скрыты из `list` и переживают `reset`. Чтение в `apps/server/src/make/workspace.ts` нормализует отсутствующие, старые и повреждённые stack/uiKit в `html-js`/`none`, не переписывая исходный файл. Частичный `PUT /api/make/:id/notes` и мосты `make:notes`/`make:setNotes` используют единый расширенный payload и сохраняют не переданные поля; `make_remember { note }` по-прежнему дописывает строку `- <дата>: <текст>`.

В `promptContext` каждого Make-хода всегда входят строгие `MAKE_STACK_HINTS` и `MAKE_UI_KIT_HINTS` из `packages/shared/src/make.ts`, после них — mode hint и первые 4000 символов заметок. `make_check` в `MakeWorkspaces.check` выдаёт предупреждения `html-no-script` для `.js`/`.mjs` и тегов `<script>` при stack `html`, а в React — `react-component-story`, если у `src/components/**/*.{jsx,tsx}` нет соседней story с тем же расширением.

Шаблоны имеют совместимый stack (без поля считается `html-js`): UI фильтрует список, а `MakeWorkspaces.applyTemplate` повторно отклоняет несовместимый шаблон до изменения файлов. Применение всегда создаёт снимок «До смены стека», затем `applyMakeUiKit` накладывает Bootstrap 5.3.3 закреплёнными CDN URL; JS bundle не добавляется в stack `html`. Scaffold выбирается матрицей `makeScaffold(stack, uiKit)`. Angular starter — standalone JIT с закреплёнными esm.sh imports и `@angular/compiler`; серверный esbuild включает legacy-декораторы и транспилирует TypeScript для превью.

**Откат правок хода (roadmap-2 п.2).** Снимок «До правок», который `makeMcp` делает перед первой мутацией хода, регистрируется в `MakeHub.rememberTurnSnapshot(turn, snapshotId)`; `turns.ts` передаёт в MCP-URL тот же `turnId`, что и внутри хода, и при сборке `merged`-meta спрашивает `deps.makeHub.turnSnapshot(turnId)` → `TurnMeta.makeSnapshotId`. `ChatColumn` у ответа с этим полем показывает «Откатить правки» (проп `onMakeRestore`, `App` даёт его только в маршруте `/make`): подтверждение через `useConfirm`, затем `make:restore` — текущее состояние перед откатом сохраняется снимком «Перед восстановлением снимка». Ход без записей файлов кнопки не получает.

**Контекст проекта в промпте (roadmap-2 п.9).** Перед ходом Make `turns.ts` вызывает `deps.makeContext(conversationId)` (в `server.ts` — `makeWorkspaces.promptContext`): блок «## Контекст проекта Make» с токенами `:root` из `tokens.css`/`styles.css` (до 40, формат `--имя: значение`) и открытыми комментариями к превью (до 20, с селекторами). Блок добавляется к `promptBase` после подсказок инструкций; при ошибке чтения — пустая строка, ход не срывается.

**Режим Make-разговора (roadmap-3 п.2).** Общее UI-правило «у non-admin нет машины — План» не применяется к разговору `assistantKind: 'make'`: Make сохраняет выбранный пользователем режим. Сервер одинаково для Claude и Codex передаёт сохранённый `permissionMode` и всегда задаёт `disallowedTools = MAKE_ONLY_DISALLOWED_TOOLS` (Bash, Edit/Write/MultiEdit/NotebookEdit, Read/Glob/Grep/LS, WebFetch/WebSearch, Task, …), поэтому встроенные инструменты недоступны: остаются `mcp__make__*` и scoped remote MCP из следующего абзаца. Итоговый режим конкретного хода определяет read-only Make MCP: явный `plan`, одноходовый «Только спросить» и автоплан большого запроса добавляют `ro=1`; `acceptEdits` и `bypassPermissions` его не добавляют. «Только спросить» после завершения хода восстанавливает прежний режим, а автоплан не записывает `plan` в разговор.

MCP-семейства `remote:machines/read/edit/bash`, `browser:*`, `console:*`,
`make:*`, `make_design:*` и `kanban:*` являются обычными источниками
конфигурации, а не безусловно обязательными возможностями вида чата. Вид чата
по-прежнему определяет, может ли семейство быть подключено вообще, но мод и
`disabledContext` исключают цельные поверхности `browser:*`, `console:*`,
`make:*` и `kanban:*` ещё до выдачи MCP URL и системной подсказки модели.
`--disallowedTools` остаётся вторым рубежом для remote и KB. Для отдельных
`kb:search`, `kb:document` и `kb:topics` одного runner deny-list недостаточно:
KB MCP получает снимок выключенных инструментов в токене хода и сам отклоняет
их вызовы до чтения базы. Фактическое изменение любого контекстного тумблера
сбрасывает Claude/Codex thread и `context_usage_json`: resume фиксирует набор
MCP при старте и без сброса продолжал вызывать уже выключенный инструмент.
Обязательным для любого другого встроенного или пользовательского мода источник
становится только после явного выбора в базовом моде Required. Сам Required разворачивает свой маркер в deny-list всех
невыбранных MCP-семейств, поэтому снимок и фактический ход совпадают.

У специализированных рабочих поверхностей есть собственные встроенные режимы: `assistantMode: 'make'` для `assistantKind: 'make'` и `assistantMode: 'console'` для `assistantKind: 'console-reader'`. Все новые разговоры этих видов создаются в соответствующем режиме независимо от пользовательского режима по умолчанию; старые разговоры со значением `workspace` не мигрируются. По составу эффективного контекста `make` и `console` намеренно эквивалентны `workspace`: проверка режима считает все три значения полнофункциональными, поэтому история, проект, БЗ, навыки, машины и общие MCP-источники совпадают. Оба специализированных мода также наследуют базовый `Required` наравне с `Workspace`, `Chat` и пользовательскими модами. Специализацию определяет `assistantKind`: Make добавляет Make-проект, превью, scoped remote и `mcp__make__*`, а Console — правила видимой консоли и `mcp__console__*`. В снимке контекста новая и старая реализации различаются элементом `assistant-mode` — названием и пояснением `Make`/`Console` вместо `Workspace`. Сервер не разрешает назначить специализированный режим разговору другого вида; UI показывает его в общем каталоге, но предлагает в селекторах только в соответствующей рабочей поверхности.

Codex ≥0.15 требует одобрения любого MCP-вызова, поэтому раннер регистрирует каждый HTTP-MCP с `-c mcp_servers.<name>.default_tools_approval_mode="approve"` (`mcpServerArgs` в `codexCli.ts`). Это разрешает вызовы Make MCP в неплановых режимах без включения встроенных инструментов; политику записи файлов продолжает держать сам Make MCP через `ro=1`.

**Make attachments and scoped machines (2026-10-29).** Make retains its explicit
`execTarget` and `workdir` in settings and across database startup. It does not
inherit a default machine. The context snapshot reports that explicit machine
and folder. Built-in shell/file tools remain disabled for both providers;
Make requests also set the runner's `toolOnly` flag so Codex cannot obtain its
normal remote-mode local sandbox bypass.

Every Make turn receives the Core remote MCP with `make=1`, `conv`, `turn` and
a short-lived `files` token. The prompt lists upload IDs and names;
`image {path: uploadId}` returns typed image content even without a machine.
The file broker unregisters the token when the turn finishes. With an explicit
machine, the URL also carries `agent` and the configured `cwd`; other project
machines and inherited project folders are not granted.

The scoped endpoint permits only `pwd` and `ls [path]` through bash, because
an arbitrary shell cannot be confined by changing its working directory.
Read/image/edit and single-file literal grep validate paths on the agent,
rejecting traversal, outside paths, symlinks and Git metadata. Missing workdir
disables machine tools. Project edits continue through Make tools.

`attachment_to_make {uploadId,path}`, `machine_to_make {machinePath,path}`
and `make_to_machine {path,machinePath}` move bytes server-side with a 10 MiB
limit; incomplete machine reads are rejected. All three reject writes in plan
mode. The Core adapter uses authorized `GET/PUT /api/make/:id/files/raw?path=...`
and passes the turn ID on writes; it never writes the Make checkout directly.
Tools are registered only when both embedded raw routes exist; remote Make is
probed by reading an existing project file through the authorized raw endpoint.
The currently pinned Make package lacks these routes, so transfers remain gated
until the binary-file card supplies them. External ticket-delegated Make does
not expose the local machine bridge.
Tests cover broker registration/cleanup, both providers, typed images, binary
transfers, plan restrictions, traversal, symlinks and settings persistence.

## Канбан: инструменты `mcp__kanban__*`

У разговора `assistantKind: 'kanban'` ход получает `kanbanMcpUrl` (`turns.ts`:
база `KANBAN_MCP_PATH` + `conv` + `turn`; в режиме «План» — `&ro=1`). Раннеры
подключают MCP-сервер `kanban` (`claudeCli.ts` — allow-list из `KANBAN_TOOLS`
с префиксом `mcp__kanban__`, `codexCli.ts` — `mcp_servers.kanban.url`), текст
поведения один на оба движка: `KANBAN_ASSISTANT_HINT` в `@voicechat/shared/llm`.
Он велит начинать с `kanban_context` (что открыто у пользователя), менять доску
инструментами, а не советом «нажмите там-то», проверять дубликаты перед
созданием задачи, смотреть `machines_load` перед запуском работы и вести серии
задач планом (`orchestration_*`).

Пока `deps.kanbanMcpBaseUrl` пуст, `turns.ts` оставляет прежний режим
предложений (`{text, commands}` c `propose.*`) — иначе ассистент вообще не смог
бы ничего сделать. Полное описание инструментов, автономии, моста в интерфейс и
оркестрации — [features/kanban-assistant.md](features/kanban-assistant.md).

## Старт хода: `claude.start`

Как только выбраны движок, модель и машина (до подготовки контекста БЗ и вложений — они
занимают секунды), сервер шлёт `claude.start {conversationId, provider, model, execTarget}`
(`turns.ts`, сразу после `requestedTarget`); те же поля несёт `ActiveTurn` в
`claude.active`. Клиент (`chatStore.applyClaudeStart`, `liveTarget`/`activeTargets`) рисует
по ним шапку «Готовим ответ…»/стрима — движок, модель по наведению и машину — вместо
догадки по `aiLabel`/`execTarget` разговора, которая не знает наследования от проекта.
По той же причине `POST /api/conversations/:id/messages` для роли `ai` без `engine`/`execTarget`
(так пишут самодиагностики) подставляет эффективные движок и машину разговора.

## Договорённости в тексте ответа (fenced-блоки)

Legacy prose choices: `pendingUserInput` also applies `ensureUserInputForm` when reading the latest published AI answer. Previously stored explicit requests such as «Выберите вариант: (1 / 2)» therefore hold automatic dispatch even without a questions fence or metadata. Explicit Send now may acknowledge the question with the selected queued message. The normalizer preserves 2–5 short parenthesized alternatives separated by `/`, `или` or `or`. This requires the updated Core process; editing source files alone does not activate the gate in an already running server.


User-input queue gate (2026-12-09): a valid questions form in the final answer is
persisted as `TurnMeta.userInput`. `ChatRepo.pendingUserInput` reads the latest
published AI message, including legacy forms. Ordinary submissions queue even
when no backlog exists; saving or submitting text does not acknowledge the question.
Automatic dispatch, approval dialogs and reconnect preserve the barrier.
Explicit Send now selects one existing queue item, publishes it after the question
and passes the question ID into admission. A form submission can also send
`answerQuestionId` on `claude.send` with the persisted answer's `messageId`.
Only a matching pending assistant message and an empty queue allow direct
admission. `answerPendingUserInput` rechecks the question and saved answer. The selected message may answer the question or change topic.
Access/accounting checks still run. A stale selection does not release the gate.
Remaining items keep their relative order; manual mode asks for approval again
after completion. A repeated question pauses FIFO again. Questions-form submission
in Core UI explicitly selects its own acknowledged queue item once.
No database schema migration or public protocol change is required.
Regression cases are in `turns.test.ts`, VoiceBar DOM tests and chat-store integration tests.

Delegated WebSocket admission selects queue IDs by command type: reorder supplies
`ids`, while edit, delete and Send now supply one required `id`. The optional ID
on `claude.queue.control` is not treated as an item identifier by this check;
that command remains outside the delegated WebSocket allowlist.

Queue preferences are stored in the chat-owned `conversation_queue_preferences`
table and are excluded from environment snapshots alongside turn-control and
queued-turn data. PostgreSQL conversion emits its conversation foreign key
separately from the table definition.

`QUESTIONS_HINT` requires structured plan approval and clarification requests.
`ensureUserInputForm` also repairs explicit terminal prose requests (including
the Russian plan-confirmation wording) before persistence. This is a conservative
text fallback, not a semantic detector for every possible question. Valid forms
are retained even when optional questions hints are disabled: user-input gating
takes precedence over widget suppression. Other disabled widget blocks are stripped.
Regression cases are in `questions.test.ts` and `turns.test.ts` (queue bypass,
manager recreation, repeated questions and custom replies).

Модель может завершить ответ fenced-блоком, который клиент вырезает и рендерит
виджетом. Подсказки о блоках — **инструкции чата**: список `Settings.chatInstructions`
(`ChatInstruction { id, title, description, enabled, kind?, text? }` в `types.ts`).
Пять встроенных (`kind`: console/explorer/questions/image/taskLaunch) без `text` дают
стандартный текст своего вида (`standardInstructionText`), `text` — правка пользователя;
инструкция без `kind` — своя, просто текст без ответного блока. «Настройки → Инструкции»
(`ChatInstructionsSettings`) умеют включать/выключать, править текст, дублировать
(копия встроенной становится своей), добавлять, удалять и «Восстановить стандартные»
(`missingBuiltinInstructions`). Per-чат: в инспекторе контекста группа «Инструкции чата»
(`chat-instructions`, пункты `instruction-<id>`, `instructionContextId`), тумблер пишет
в `disabledContext`. Эти инструкции остаются обычными настраиваемыми источниками даже
при просмотре базового мода Required: обязательными для наследников становятся только
пункты, явно включённые в `Settings.requiredContextItems`. Снимок всегда возвращает
`details.Текст` для каждой инструкции — стандартный или сохранённый пользовательский, —
поэтому карточка показывает точный текст и у включённого, и у выключенного источника.
Сервер (`turns.ts`) берёт `effectiveChatInstructions(settings,
disabledContext)` и подмешивает `appendChatInstructionHints`; стандартные консоль и
проводник без правок склеиваются в одну tool-подсказку. Хинт вопросов отдельно
требует `questions`-форму, когда пользователь прямо просит вопрос с вариантами:
это делает включённую инструкцию детерминированно проверяемой реальным ходом. Старый формат настройки
(`Record<kind, boolean>`) и отсутствие поля приводит `normalizeChatInstructions`
(в `database.getSettings`). На «открой консоль» без инструкции модель отвечает текстом. Сервер дополнительно
вырезает блоки выключенных инструкций из готового ответа (`stripDisabledInstructionBlocks`
в `onDone` до `parseTaskLaunchRequest`): модель помнит формат по сессии и может выдать
блок сама — в БД и `claude.done` он не попадает. Парсеры блоков включённость не проверяют.

- ` ```tool ` + JSON `{kind: 'console'|'explorer', agentId?}` → встроенная утилита
  по машине (`packages/shared/src/tools.ts`, подсказка модели — `TOOL_HINT`).
  Блок может добавить и само приложение, распознав команду пользователя
  (`detectOpenUtility`).
- ` ```questions ` + JSON-массив `{q, options, multi?}` → форма уточняющих
  вопросов; выбранные ответы уходят обычным сообщением пользователя
  (`packages/shared/src/questions.ts`).
- ` ```image ` + JSON `{path, agentId?, caption?}` → созданная моделью картинка
  прямо в сообщении (`packages/shared/src/images.ts`, подсказка — `IMAGE_HINT`).
  `path` — **абсолютный путь**, но лежать файл может в двух местах, и это
  главная грабля. Встроенные генераторы картинок самих CLI пишут **на сервер**, в
  профиль пользователя (Codex — `<профиль>/.codex/generated_images/<сессия>/<call-id>.png`),
  даже когда команды хода уходили на машину: CLI-то запущен в контейнере. Модель,
  создавшая файл своими руками на машине, наоборот, даёт путь её хоста. Поэтому
  Поэтому после хода сервер **перекладывает такие картинки на машину разговора**
  (`apps/server/src/imageRelocate.ts`): читает файл из своей области, пишет его
  через `fs.write` в `<корень машины>/.generated_images` и переписывает блок на
  путь машины + `agentId`. Дальше браузер берёт картинку прямо с машины по HTTP
  (см. `machines.md`), а сервер из цепочки уходит. Осечка на любом шаге (машина
  офлайн, запись запрещена) оставляет картинку серверной — тогда работает прежний
  путь: `MessageImage` без явного `agentId` спрашивает сервер
  (`GET /api/files/read`, мост `window.files`), при 404 читает с машины через
  `fs.read`, и показывает base64 как data-URL.
  Прямые адреса машины клиент строит **только для путей внутри `.generated_images`**
  (`machineImageUrls`) — другие каталоги агент по HTTP всё равно не отдаёт, а каждый
  мёртвый адрес стоил браузеру таймаута соединения. Даже валидный адрес ждём не
  дольше 4 с (`DIRECT_URL_TIMEOUT_MS` в `MessageImage`): не ответил — следующий
  адрес, кончились адреса — байты через сервер.
  Здесь же fallback по формату: обычная markdown-картинка с локальным путём
  распознаётся так же — модели пишут так по привычке, а браузер такой `src` не откроет.

  **Частичных кадров нет.** Codex шлёт единственное событие `image_generation_end`
  — уже с готовым файлом; ни старта, ни промежуточных версий картинки в потоке не
  бывает, так что «прогрессивный рендер» как в ChatGPT воспроизвести нечем. Вместо
  него `MessageImage` в живом ходе (`live`) показывает плитку-заглушку с бликом и
  **перечитывает файл раз в 700 мс**, пока ход не завершится: путь в тексте иногда
  появляется раньше, чем файл дописан, и без опроса это была бы вечная ошибка.
  Ошибку показываем, только когда ход закончился, а файла всё нет.

Все три парсера — чистые функции без DOM и сети, тесты рядом. `parseQuestions` также принимает сообщение, которое целиком состоит из валидного JSON-массива `QuestionSpec`: это fallback для транспорта, который снял обёртку ` ```questions `. JSON внутри обычного текста без fence не распознаётся. Перед отправкой модель получает ещё и `CHANGE_AUTHORIZATION_HINT` (`packages/shared/src/prompt.ts`): до изменения проекта она обязана спросить, создать ли задачу в TODO, поставить её в InProgress или работать прямо в чате; в последнем случае после работы отдельно спрашивает разрешение на commit/push. Подсказки
навешиваются в `turns.ts` цепочкой `appendChangeAuthorizationHint(appendImageHint(appendToolHint(appendQuestionsHint(…))))`.

Служебные блоки **не озвучиваются**: `SERVICE_FENCES` в
`packages/shared/src/sentences.ts` (`tool`/`questions`/`image`) заставляет
`splitSpeakable` и `prepareTtsText` пропускать их молча, а не подставлять
заглушку «Далее пример кода». Заводишь новый служебный блок — добавь его туда,
иначе TTS начнёт его проговаривать.

## База знаний в ходе модели (авто-контекст + `mcp__kb__*`)

Режим разговора `kbContextMode` управляет тремя ветками в одном месте
(`turns.ts`): `auto` — сервер подмешивает контекст БЗ в промпт при высокой
уверенности И выдаёт модели инструменты `mcp__kb__*`; `manual` — авто-инъекции
нет, инструменты есть, системный хинт усиленный («сначала БЗ, потом код»);
`off` — ничего. Системный хинт (`kbToolHint`, `packages/shared/src/kb.ts`)
несёт вторым абзацем `KB_GAP_RULE`: молчание базы или неполный ответ, закрытые
кодом либо разработкой, обязаны вернуться в базу записью — дополнением того же
раздела, по проверенному коду и без догадок. Хинт добавляется на КАЖДЫЙ ход с
`kbMcpUrl` (`claudeCli`/`codexCli`), поэтому правило одинаково действует в чате
и во всех фазах CI-рана; механика записи — в
[kb-workflow.md](kb-workflow.md#пробел-базы-знаний-обязан-стать-записью). Инструменты подключаются ВНЕ ветки `remote`: база read-only и
нужна модели даже в ходе без машины. Выключатель на весь срез — `VC_KB_TOOL=off`.

MCP-эндпоинт `/mcp/kb` stateless, ход адресуется токеном `?turn=`, который
`TurnManager` выдаёт при старте и снимает во всех выходах хода. Claude получает
`--mcp-config` и общий `--append-system-prompt` (у CLI он один — хинты remote и
БЗ склеиваются); `--allowedTools` в ходе без машины намеренно не передаётся,
чтобы не сломать автоодобрение Read/Grep (escape hatch `VC_KB_TOOL_ALLOWLIST=1`).
Codex получает `-c mcp_servers.kb.url=…` до ветвления plan/remote. Базовый URL для `remote-bash` и `kb` сервер строит одной функцией `buildPublicMcpUrl` (`apps/server/src/mcp/publicBase.ts`): если задан `VC_MCP_PUBLIC_BASE`, исполнитель получает адрес вида `http://voicechat:8787/...`; без env остаётся dev/test-фолбэк `http://127.0.0.1:<PORT>`. Это важно именно для контейнера-исполнителя: его собственный loopback — не loopback Fastify-сервера. Пока CLI жил в контейнере `voicechat`, loopback совпадал и env был необязателен; с переездом на `runner-work`/`runner-personal` его отсутствие стало тихой поломкой — MCP-серверы не стартуют, `mcp__remote__*` и `mcp__kb__*` пропадают из хода, а сообщения об ошибке нет ни в ленте, ни в логе. Поэтому дефолт прописан в compose (`VC_MCP_PUBLIC_BASE: ${VC_MCP_PUBLIC_BASE:-http://voicechat:8787}`), а сервер печатает предупреждение на старте, если исполнитель настроен, а база — нет (`mcpBaseMisconfigured`).

По той же схеме к ходу разговора подключается MCP-сервер `browser`
(`/mcp/preview`, `apps/server/src/mcp/previewMcp.ts`): инструменты
`mcp__browser__open|read|find|click|type` управляют панелью веб-превью
пользователя и читают DOM открытой страницы. URL с токеном хода уходит полем
`LlmRequest.previewMcpUrl`, хинт — `previewToolHint()`
(`packages/shared/src/previewActions.ts`); сервер лишь транслирует действие
клиентам по WS (`preview.action`/`preview.result`) и ждёт ответ, исполняет его
браузер с активным чатом хода. Module details: `web-reader:README.md`.

For non-delegated Make turns without a bound browser, `turns.ts` issues
`previewMcpUrl` for the Make conversation itself and sets
`previewSurface: 'make-preview'`. The prompt explicitly targets the user's
open Make panel, requires `browser_capabilities` first and uses `screenshot`
when supported, otherwise `read`. `make_preview_closed` asks the user to open
that preview. Bound Reader browsers keep their own conversation token and
`panel`/`chromium` surface. See [Make browser routing](features/make-browser.md#scoped-make-execution).

The same prompt explains `make_stand_proxy_off`: a stand frame with the server proxy off (Make
`boundProxy: false`) answers assistant actions with this code, and the model is told to enable the
proxy with `stand_update` (`proxy: true`) instead of asking the user to reopen an open preview.

Сборка блока контекста (порог `autoInjectAllowed`, формат разделов, точные
символы каждого) живёт в `kb/autoContext.ts` — ОДНА на ход чата и на ход модели
в CI-ране. Ран берёт режим не у чата, а у проекта (`ci_kb_context_mode`) и
фиксирует его в `ci_runs.kb_context_mode` на старте; инструменты подключаются к
работе модели, fix-loop и резюме, токен снимает `withKbTools` в `ci/modelHooks.ts`
во всех выходах хода — включая отмену рана. Подробности — `features/ci-runner.md`.

Каждое обращение (и авто-инъекция, и вызов модели) пишется в телеметрию и
рассылается кадром `kb.usage` — см. `features/kb-usage.md`.

## Наблюдатели сессий Claude Code и Codex

Серверные `/api/cc/*` и
`/api/cx/*` больше не читают диск напрямую: `routes/rest.ts` проксирует в
`RunnerFsClient`, а тот вызывает файловые роуты исполнителя `/v1/fs/cc/*` и
`/v1/fs/cx/*`, сохраняя наружу прежние формы ответов.

Live-tail больше идёт не через локальный `fs.watch` сервера, а через SSE
`/v1/fs/cc/watch` и `/v1/fs/cx/watch`. `session.ts` выбирает либо локальные
watchers, либо `observerTail` от `buildServer`; при вынесенном исполнителе это
`RunnerFsClient.watchCc/watchCx`. Клиентский контракт `cc.tail` / `cx.tail` не
меняется, а reconnect сервера к исполнителю продолжается с `Last-Event-ID`, чтобы
не терять хвост между переподключениями.

Тот же файловый клиент обслуживает и `GET /api/files/read`: сервер сначала
пытается прочитать картинку через `/v1/files/read`, а локальный `serverFiles.ts`
оставляет только как fallback для режима без удалённого исполнителя. Это же чтение
использует `imageRelocate.ts`, поэтому PNG, которые сгенерировал Codex внутри
профиля исполнителя, теперь можно безопасно переложить на машину разговора, не
монтируя профиль в контейнер сервера.

## Anthropic-совместимый gateway (входящий)

`apps/server/src/anthropic/gateway.ts` поднимает `/v1/messages` и
`/v1/messages/count_tokens`, чтобы **внешний** Claude Code мог использовать этот
сервер как endpoint. Прокси прозрачный: тело не преобразуется (кроме
опционального маппинга имён моделей `VC_CLAUDE_MODEL_MAP`), поэтому сохраняются
tools, thinking, prompt caching, SSE и beta-заголовки. Backend — либо `upstream`
(проброс на реальный Anthropic-совместимый URL), либо `codex` (локальный CLI).
Без `VC_CLAUDE_UPSTREAM_URL` отвечает 503. Токена gateway не спрашивает, но с
59f9178 **пускает только из локальной сети**: адрес клиента проверяется
`isLocalNetworkAddress` (loopback, 10/8, 172.16/12, 192.168/16, link-local, fc00::/7),
иначе 403 `permission_error`. Когда запрос пришёл с локального адреса (типично
из-за прокси), реальный клиент берётся из `x-forwarded-for`. То есть наружу его
всё равно не выставляют — фильтр по сети не заменяет авторизацию.

## Проброс Bash на машину пользователя

For [CLI folder chats](machines.md#cli-folder-mode), the remote MCP bridge
applies the saved machine and folder to `read`, `edit`, `grep` and machine
image reads. Image lookup skips the project directory fallback. Recursive
search uses `find -P` to pass only regular files to grep, so it does not
follow nested symlinks. Turn attachments keep their own lookup rules.
The folder check does not apply to `bash`.

In a Lab rehearsal the gateway simulates shell calls even when the variant
names a machine. An ordinary Lab run can forward a shell call only with an
explicit matching target. A stage replay receives no remote endpoint.
See [Lab isolation](server-internals.md#instruction-laboratory-2026-12-23).

For a project with accessible machines, the `machines` tool includes the
number of accepted reconnects in the last ten minutes and any duplicate
agent warning when the machines service provides health. See
[machine lifecycle](machines.md#подключение-и-жизненный-цикл).

Когда ход идёт с выбранной машиной, встроенный Bash у claude выключается, а
вместо него подключается MCP-сервер `remote` (`apps/server/src/mcp/remoteBashMcp.ts`,
путь `/mcp/remote-bash`) с инструментом `bash`, выполняющим команду на агенте.
Эндпоинт stateless (свежий сервер и транспорт на каждый POST) и защищён секретом
процесса в query-параметре `k`. Детали политики — `machines.md`.

**Screen tools.** For a non-Make chat with a selected machine, Core registers
a short-lived `files` token even without attachments. The token binds the
user, conversation and selected agent. The remote bridge checks that scope
and the current policy on each request. The six `machine_browser_*` tools,
`machine_screen_capture` and `machine_screen_input` operate only on that
agent. In read-only mode only permitted screenshots, screen capture and
accessibility tree reads remain available. See [machine access](machines.md#remote-screen-and-browser).

**Media tools.** The same turn scope and selected machine apply to
`machine_camera_snapshot`, `machine_microphone_record` and `machine_speaker_say`.
Only the owner or an administrator can use enabled devices. Camera and
microphone calls return MCP image and audio content. Speaker playback
requires a writable turn. Text synthesis also checks `voice.tts` for the
conversation account. See [machine access](machines.md#remote-screen-and-browser).

**Project machines.** With `project=<id>`, the bridge uses
`db.machines.listProjectMachines` to resolve project machines. A nonempty
list enables `machines` and the optional `machine` argument for shell and
file operations. The argument accepts a name or ID. Без `machine` всё идёт на выбранную
машину с `cwd` хода (прежнее поведение); с `machine` другой машины `cwd` — её
`project_machines.path`, а пустой путь — отказ до обращения к машине. Query
`project` дописывает сервер, а не модель: `turns.ts` — когда чат привязан к
проекту и в проекте есть другие машины, `ci/modelHooks.ts` (`remoteOf`) — для
ходов CI-рана; там же в `remote.projectMachines` уходят имена ДРУГИХ машин, и
`claudeCli`/`codexCli` называют их в системном хинте (у claude
`mcp__remote__machines` добавляется в allow-list). Ход вне проекта и проект с
одной машиной работают по-старому — ни инструмента, ни параметра. Гейты `ro=1`
(план) и гейт чтения файлов применяются до резолва машины и от неё не зависят;
границы закреплены в `mcp/remoteBashMcp.test.ts` («машины проекта»),
`turns.test.ts`, `ci/modelHooks.test.ts` и `cli/*.test.ts` исполнителя.

Тело запроса читает **сам транспорт MCP**, а не Fastify: маршрут зарегистрирован в
своей области видимости (`app.register`), где сняты унаследованные парсеры и
поставлен парсер-пустышка на `*`, а `transport.handleRequest` вызывается без
третьего аргумента. Так сделано не ради стиля: если тело вычитает Fastify,
`hono/node-server` внутри MCP-SDK вешает слушатель `end` уже после конца потока,
считает запрос недосланным и через 500 мс «дренирует» соединение — сокет рвётся
после каждого вызова, а на ненастоящем сокете `app.inject()` таймер падает с
`socket.destroySoon is not a function`, то есть необработанным исключением
процесса уже после того, как тесты позеленели. Снятие парсеров обязательно:
без `removeAllContentTypeParsers()` Fastify ругается на дубль общего JSON-парсера
из `server.ts`. Регрессия закреплена в `mcp/remoteBashMcp.test.ts` — тест ждёт
800 мс после ответа и требует, чтобы `uncaughtException` не пришёл.

Правило общее для всех MCP-эндпоинтов сервера: так же устроен MCP базы знаний
(`kb/kbMcp.ts`, `/mcp/kb`) — он раньше передавал транспорту разобранное Fastify
тело третьим аргументом, и отложенные таймеры «дренирования» валили весь прогон
серверных тестов уже после того, как все файлы позеленели (падало на случайном
файле — том, что выполнялся в момент срабатывания таймера, — поэтому диагноз
искали не там). Тот же тест на отложенные исключения теперь есть и в
`kb/kbMcp.test.ts`.

**Автоодобрение файловых инструментов обязательно.** В headless (`claude -p`)
`--allowedTools` работает как allow-list АВТООДОБРЕНИЯ: инструмент, которого в нём
нет, объявлен модели, но каждый вызов упирается в неодобренное разрешение и не
происходит. Пока в списке был один `mcp__remote__bash`, добавленные позже
`read`/`grep`/`edit` того же сервера были ровно в этом состоянии: модель их
пробовала, получала отказ и возвращалась к `cat` внутри `bash` и правкам через
heredoc — то есть к поведению, ради отмены которого их и делали (замер: в ране
02.08 шесть отклонённых вызовов файловых инструментов и 54 чтения файлов через
`bash`). Поэтому `claudeArgs` кладёт в allow-list ВСЕ инструменты сервера
`remote`, а хинт называет их модели.

С 2026-09-10 браузерные `tabs`, `new-tab`, `select-tab`, `close-tab`, `reload`,
`stop-loading`, `frames`, `styles`, `reset-session`, `dialogs`, `handle-dialog`, `downloads`, `read-download`, `cancel-download` и `delete-download` также входят в allow-list Claude при подключённом preview MCP,
если список включён из-за remote или `VC_KB_TOOL_ALLOWLIST=1`. Это касается и
обычного Reader-чата, и QA-поверхности Chromium. Сервис проверяет доступ к
Chromium-цели и не исполняет эти команды в iframe. Аргументы обоих вариантов
хода покрыты `apps/llm-runner/src/cli/claudeCli.test.ts`; тест не запускает настоящий CLI.

**Одной директивы мало.** Правки после этого переехали на `edit` целиком, а
чтения — нет: модели удобно одной командой скомбинировать поиск с чтением. Гейт
`mcp/bashFileRead.ts` отклоняет команду, вся суть которой — прочитать файл
рабочей копии, и возвращает готовый вызов `read` с окном строк (детали и границы
— в `machines.md`). Промпты обоих движков про гейт предупреждают заранее, чтобы
отказ не был для модели сюрпризом. У codex allow-list нет (вызовы MCP идут с
`--dangerously-bypass-approvals-and-sandbox`), но его промпт файловые инструменты
тоже обязан называть: иначе модель знает только про `bash`.

**Абсолютные пути внутри `cwd` разрешены.** `remotePath` принимает и путь от
`cwd`, и абсолютный путь, если тот лежит внутри `cwd` (Windows-путь сравнивается
без учёта регистра и слэшей, `..` запрещён всегда). Раньше любой ведущий слэш
давал отказ «путь должен быть относительным», а модель читала его как
«инструменты привязаны к чужому workspace»: абсолютные пути она видит и в
промпте, и в выводе собственных `bash`-команд. В ране `d2ba80bc` (CHAT-108) codex
после такого отказа ушёл писать файлы через `python3 -c` в `bash`, не смог и
закончил ход, не создав ни одной правки, — ран при этом отчитался успехом (защиту
от этого см. в [features/ci-runner.md](features/ci-runner.md#пустой-ход-модели-не-может-закончиться-успехом)).
Without URL `root` parameters, paths outside `cwd` remain forbidden.
Repeated `root=<absolute-directory>` query parameters grant access to additional
owner workspaces on the selected machine. `read`, `edit` and `grep` use the same
`remotePath` resolver: relative paths still start at `cwd`; absolute paths must
be inside `cwd` or one of the roots. Rejections list all allowed roots. Roots
must be absolute directories without `..` or NUL; filesystem roots (`/`, `C:/`)
are rejected with HTTP 400 before tool execution. Windows comparisons ignore
case and slash direction. These grants do not apply to other project machines.
This version of the endpoint exposes no separate `write`, `glob` or `list` tools. Границы закреплены в
`mcp/remoteBashMcp.test.ts`: абсолютный путь внутри `cwd` доходит до реестра,
`/repos/other` и сосед с общим префиксом (`/repos/taskX` при `cwd=/repos/task`)
отклоняются до обращения к машине, `..` внутри абсолютного пути запрещён,
Windows-путь сходится без учёта регистра и направления слэшей.

`grep` runs `grep -E` and accepts both spellings of an alternative (`A|B`, `A\|B`). When that finds nothing or the
expression is invalid, the same text is searched literally, so code such as `useState(null)` is found as written.
`edit` with an empty `oldString` creates a missing or empty file. When the old text is not found, the error shows the
lines around the place whose first line matches (`mcp/textSearch.ts`).

В режиме `plan` с выбранной машиной CLI не получает нативный plan-режим: он блокирует MCP-инструменты. Вместо него сервер запускает CLI в `default`, подключает remote MCP с `ro=1` и передаёт `readOnlyRemote`; для Codex это также позволяет нужный remote bypass. Гейт `remoteBashMcp` при `ro=1` отклоняет изменяющие shell-команды и `edit`, поэтому модели остаются `read`, `grep` и команды исследования (`ls`, `git log/diff/status`). MCP базы знаний подключается отдельно и остаётся доступным: он read-only. Без выбранной машины ход остаётся нативным `plan` с локальным read-only sandbox. Исключение — ход канбан-ассистента (`kanbanMcpUrl`): для Claude он идёт в `default` с `MAKE_ONLY_DISALLOWED_TOOLS` (как Make без машины), для Codex — в `plan`, а `ro=1` доска получает только при явном `permissionMode: 'plan'` самого разговора (`kanbanExplicitPlan` в `turns.ts`). Иначе принудительный plan хода без машины делал доску read-only, и ассистент отвечал «Kanban API требует подтверждения доступа, но подтверждения запрещены» (инцидент 2026-09-02).

## AI-помощник формулировки

`PromptSuggester` выполняет короткий одноразовый CLI-вызов без session id и с `executionDisabled: true`. В отличие от разговорного хода, движок и модель берутся из `Settings.aiAssistProvider` и `Settings.aiAssistModel`; пустая модель означает дефолт движка (для Claude по умолчанию используется `haiku`). Активные `ModifierPrompt` добавляются в системную инструкцию в порядке массива. Ответ ожидается как JSON `variants`, очищается, дедуплицируется и ограничивается четырьмя элементами.


## Предпросмотр контекста обязан совпадать с ходом

Core builtin text is indexed in `apps/server/src/prompt/builtinRegistry.ts`
and `builtinTools.ts`. Admin-only GET `/api/studio/builtin-items` lists the
effective revisions. GET on an ID returns defaultText, text and history.
PUT accepts text, optional comment and expectedRevision (zero initially).
The unique next revision in `builtin_revisions` rejects competing writes
with 409. POST on `/:id/rollback` restores the given revision or the previous
one. Revision zero and DELETE select the code default. Both append history.
Immutable entries, removed markers and text over 8 KiB for MCP or 64 KiB
otherwise return 422. Tool names and schemas remain in the registrations.
`builtin_revisions` is chat-owned configuration history and is retained in
environment database snapshots. It is not part of `SNAPSHOT_SENSITIVE_TABLES`
or `scripts/prod/snapshot-exclude.txt`; `db/ownership.test.ts` verifies both the
shared exclusion manifest and retention of this table.

`loadBuiltins` reads the current heads at assembly. The context inspector
uses the same resolver for shared blocks. Operator overrides apply to the
fallback only, before merging stored entries. A draft keeps precedence.
For Core MCP overrides, the opaque builtinSet query parameter points to a
process-local attempt and is released with the turn tools. It conveys no
authority. The catalog request must reach the same Core process. External
services do not participate. Applied items use builtin.* IDs in assembly
and source builtin in snapshot and usage. Snapshot diff resolves those IDs
against current heads. A disabled or missing catalog can leave tool metadata
incomplete. The replay path uses its original request.

The inspector and Studio mode preview apply the same Required exclusions and
fixed source classification as the turn in `prompt/modeAssembly.ts`. After
`compileContext`, an explicit order sorts groups stably within each transport
field. A merged console and explorer hint stays in one block with both IDs.
Without an explicit order the turn keeps its original separators. Static
preview excludes the current message and message-dependent dispatcher choices.
POST /api/studio/mode-preview accepts optional `text` for a message-specific
preview. Fast routing uses studioDispatch without calling a model. The same
compileModeContext function renders Studio knowledge and routing instructions
for previews and live requests. Their manifest IDs are `studio-knowledge`
(knowledge) and `studio-routing` (rules). Knowledge requires auto mode and
VC_STUDIO_KNOWLEDGE=1. Disabling project binding excludes project defaults.
The live turn skips this lookup during isolation, replay, delegation and
assistant-context requests. Without a resolved mode the turn skips dispatch.

For ordinary non-delegated turns outside replay, turns.ts records contextManifest
before stageClient.send when an explicit order applies or the outgoing system
prompt (or user prompt without one) starts with the compiled text. With an
explicit order the manifest follows the final layout. Entries preserve order, grouped itemIds,
title and the SHA-256 revision of JSON.stringify([itemIds,text]). They omit
block bodies. This covers compileContext blocks at the Core client boundary.
For staged Make calls, makeFlowClient records contextStages before each
client.send in dispatch order, including retries. Each entry contains stage
title, attempt, selected model, prompt and system character count and source
revisions. File-scoped calls use the same required and withInstruction filter
as scopedPrompt. Other calls inherit the compiled blocks and UI appends
make-ui-qa. Blocked stages without a dispatch have no entry. turnTotal.stageChecks
compares each manifest with the current preview. Task text, prior results and
tool hints affect prompt length but are outside the block comparison.

For a single ordinary call the snapshot's
turnTotal.blockCheck compares the latest stored request with today's preview
by ordered source IDs. Positions start at one. Missing or invalid manifests
produce null, while an empty array means both recorded sets were empty.

The context snapshot's promptPreview.turnTotal.lastInput pairs the latest
published assistant request with counters from that same message. The model
and estimates refer to the recorded request even if the current model changed.
call is contextInputTokens only. turn sums inputTokens, cacheReadTokens and
cacheCreationTokens after turn normalization. Missing ordinary input leaves
turn undefined. Neither a thread total nor a sum of calls measures a single
context window. ChatRepo.lastMessageRequest reads the counters separately
from the compact request without fetching the activity log.

For ordinary non-delegated, non-staged dispatches Core samples tools/list
from the outgoing MCP URLs in parallel (llm/catalogSize.ts). No redirects,
2.5 s timeout, 1 MiB per endpoint. The turn never waits for the sample.
TurnRequestInfo.toolCatalog contains only aggregate chars, count and
completeness for name, description and inputSchema. Missing pages or a
failed endpoint mark partial results. A late or entirely failed sample may
leave no measurement. The inspector uses only the last request with matching
provider and model and converts chars with approxTokens. This describes the
previous available MCP catalog before runner filtering or lazy loading.
It excludes native provider tools and cannot establish billed input usage.

Both the inspector and cold starts use conversationHistory in prompt/coldStart.ts.
It reads published history via ChatRepo.historyText, including stop notes and
the Make summary boundary with at least four recent messages when available.
The turn may also supply a retry cutoff and attachments. A preview has neither.
turnTotal.windowTokens comes from modelWindowTokens. A resumed conversation
includes sessionTokens only for a matching provider and model. This is the last
measurement, not an exact token count for the next turn.

Core uses compileContext for common prompt blocks in REST and turns. A revision
is the SHA-256 digest of JSON.stringify([itemIds,text]). This digest does not
cover later additions such as tool instructions. The /mode "name" task command
also accepts an ID. A temporary mode can narrow the current mode, never widen
it. It runs without a saved provider session. No delegation or assistant context
can invoke that command. Form answers also skip mode dispatch.

Versioned presets may set autoTag to # followed by 1–32 Unicode letters,
numbers, underscores or hyphens. Tags are unique ignoring case. Core checks
only the first trimmed user segment for a whole tag, whitespace and a task.
Plan and required-only chats skip automatic selection. Unknown or incompatible
tags remain ordinary text. A compatible preset uses the same one-turn session,
model checks and union of exclusions as /mode. Tags never start a second dispatch.
An explicit path uses /mode ID /mode "Unique name" task in the first
segment. Core accepts up to five distinct preset IDs. Each step validates
the model and can only retain or narrow the preceding assistant mode.
Exclusions accumulate across the path. The last nonempty resolved model
wins. Unknown, ambiguous, repeated or incompatible modes stop dispatch.
Only the final task and remaining segments go to the single temporary
request. Narrowing Make to Chat also disables the Make text file protocol.

Model selection in a preset is explicit. Empty keeps the current chat model.
The value "inherit" requires exactly one distinct effective model across parent
and mixins. The shared resolver rejects conflicts and missing candidates. Both
the configuration endpoint and /mode validate the resolved provider and model.

The furniture regression in makeFlow.test.ts injects ECONNRESET into the
CSS writer. It checks that only this writer retries, all three reviewers
finish before one batch of three files, and the simulated signed preview
confirms the catalog text and GET api/products. It uses mock model, file
and browser calls.

For static Make projects, /parallel --apply accepts scoped nodes with an
optional write path. Each writer owns one existing file from its files array.
Case-insensitive duplicate owners and unassigned paths invalidate the graph.
Plan, QA, read-only endpoints and resume cannot apply writes. --estimate
only computes costs. Writers have no tools and return change {path,content}
alongside a passing report. Core strips the change before passing summaries
to dependencies. Each task reads its assigned paths from the original snapshot with changes
from its direct and transitive prerequisites overlaid. Independent branches
cannot see each other's proposed changes. After all pass, Core
re-reads every input and sends one make_apply_changes batch (60000 bytes
per file, 150000 total). A process-local guard serializes concurrent graph
submissions per conversation. This does not lock external editors between
the final read and write. If confirmation is lost, inspect files before retrying.

With acceptance:true, Core adds three mandatory static model reviews of the
proposed files (accept-ui, accept-api, accept-security). These nodes depend
on all writers and count toward estimates, concurrency, cost and depth limits.
At most six writers at depth four or less and nine initial nodes are allowed.
A failed or invalid report blocks submission. After a confirmed write Core
calls make_check and compares all assigned paths against the reviewed snapshot.
The static gate requires the Make MCP success response. Lint warnings alone
can block acceptance even when the editor reports zero errors. Failure messages
distinguish this gate, browser evidence, a failed reread and a content mismatch.
A mismatch names the first differing assigned path.
The web_reader_panel engine uses plain text and idle waits. The subsequent
visibility, project URL, network and error checks remain mandatory.
Use /parallel --verify {"text":"Catalog","api":"api/products"} to repeat
only the browser checks on current files. This command neither invokes a
model nor applies a batch or changes the outcome of an earlier review.
Failed verification interrupts the run without reverting confirmed changes.
Optional runtime {text, api?} requires acceptance:true. Core checks browser
capabilities and status before billing and again before opening a fresh
preview after the write. The embedded panel accepts only the current
conversation's /api/preview/make/<id>/index.html, over HTTPS or local
loopback HTTP. Only same-origin HTTP resources are allowed on loopback.
Other engines require the signed app.internal preview link. It waits for visible text and
network idle, verifies page identity from page.url (route.url fallback,
ignoring the hash), and rejects browser errors, failed or external HTTP
requests and incomplete network logs. If api is set, the app must issue a
GET returning 2xx at the specified project-relative api/... path. Core does
not synthesize requests or interact with forms. Verification precedes the
final file comparison. The preview grant and logs stay out of model requests
and result summaries. Estimates do not open the preview.

For read-only Make reviews, an explicit dependency graph can be supplied as
`/parallel --graph {"nodes":[{"id":"a","task":"review"},{"id":"b","task":"summarize","needs":["a"]}]}`.
The parser accepts at most 12 nodes with depth up to 5 and concurrency 1 to 3.
Only direct dependencies supply result text (4000 characters each), the digest
of the full result and a truncation flag. Core stores completed graph results in review_runs. Each row is scoped to a
user, conversation and project. Snapshot exports exclude this table.
With concurrency 1, budgetUsd stops admission of the next node on unknown
or exhausted cost. It cannot cap the cost of an in-flight call.

A graph can assign a files array to every node. In this case Core reads the
listed Make files, validates the path, byte size and total size, and sends a
tool-free request with the task, required source blocks, assigned files and
direct dependency results. A root needs at least one file. Limits are eight
paths per node, 24 distinct paths, 60000 bytes each and 150000 bytes total.
The JSON verdict must have exactly verdict (pass or fail), summary and files.
File-scoped review groups use {id, task, children}. Each group has one to six
children. Dependencies refer to siblings in the same scope and IDs are unique
across the entire graph. Groups normalize to local nodes with kind=collect,
files=[] and needs listing the children. The flat form is also accepted.
The shared limits are 12 steps including collectors, depth five and up to three
concurrent jobs. All steps share the same ownership lease and checkpoint.
A collector never dispatches a model. It records direct input IDs, SHA-256
revisions and summaries capped at 320 characters each, shortened further to
fit a 4000-character JSON report. Nested groups identify their member IDs.
A failed prerequisite blocks its parent and is named in the failure message.

/parallel --estimate accepts a new file-scoped review graph in a Make
conversation. Core validates dependencies, permissions and files and reports
tariff estimates without claiming a run or calling a model. Each estimate uses
the scoped prompt, a 4000-character allowance per direct dependency and 1000
output tokens. Retries are excluded. A new sequential scoped run with a budget
and a known total above the threshold stops before model dispatch. Unpriced
calls still close budget admission. The optional graph instruction (up to 1500
characters) is part of the scenario and its fingerprint, never the library.

recover:true opts a scoped review into one retry after a silent idle timeout
or malformed output. Idle recovery requires a successful cancellation request,
no prior output, activity or usage, no configured budget and time left before
the deadline. The retry shares the network retry allowance. Late events are
ignored. Negative verdicts and questions are not automatically resubmitted.

Failed or malformed reports block descendants. Opt-in repair permits one
delayed retry for malformed output, subject to the budget. It does not retry
a negative verdict or a clarification request. Resume compares SHA-256 file
snapshots per node and drops changed results and their transitive descendants.

For scoped text reviews, economy:true ranks models from the current provider
after access checks. The forecast uses the shared pricing catalog, the prompt
length divided by four (rounded up), and 1000 output tokens. Unknown prices are
excluded. A sequential graph with budgetUsd blocks the next call when the
forecast exceeds the remainder. The estimate is not a hard cap on an answer.
Model evaluation graphs reject economy and automatic format repair.

Independent evaluation nodes use expected (pass or fail), an optional provider-
qualified model and optional guidance. Core checks model availability for the
current provider before reading files. The expected verdict stays out of the
model prompt. The comparison reports time and the returned price when known.
New comparison results persist elapsedMs per attempt alongside the verdict.
Older records omit the duration. Setting image:true on a comparison graph
requires exactly one attachment on the current turn and a positive executor
inputImages capability for the provider. Core converts the first frame to
JPEG (up to 768 px per side and 128 KiB) and forwards the same normalized
copy as input-0.jpg to all variants, including holdouts. It does not include
the upload path in the scoped prompt. The comparison record stores a flag,
not the image bytes. Visual runs cannot resume, use a budget threshold or
obtain a text-only estimate. Missing capability or invalid input stops
dispatch before file reads and model calls.
Agreement measures consistency with the supplied reference. A holdout node
uses a separate file and the same model, guidance and optional instruction as
a primary node. Core rejects reused paths and identical trimmed content before
dispatch. Each check has an isolated prompt. A missed defect, false alarm and
invalid response format have distinct labels. A comparison node may specify
withInstruction for a single optional instruction already present in context.
It requires a matching control without guidance or that instruction. Required
blocks remain in both prompts. The comparison never edits chat settings.

Graph reviews use plan permission mode without the KB and history MCPs.
For feedback-enabled runs, the owner history can include per-attempt counts
of tool calls, matched result IDs and structured check calls. Tool arguments,
output text and provider IDs are excluded. Check counts convey invocation only.
The numeric --journal export omits the feedback evidence object.
With feedback:true, an optional trailing CONTEXT_FEEDBACK JSON object maps
known source IDs to necessary, useful, unused, excess, duplicate, interfering
or missing. Ratings are excluded from dependency text. After a successful
graph, two or more exclusively unused, excess or duplicate ratings on an
optional instruction can produce a make.recommendation event. It does not
change any setting. Error-only or disabled diagnostics suppress these events.

Make Flow supports --no-log or --log=errors|standard|detailed before --graph.
GET /api/conversations/:id/review-runs returns the 20 most recently updated
review checkpoints from the last seven days for the owner, conversation and
project. Delegated requests are denied. This private, non-cacheable summary
omits tasks and answer text. Completed answers expose a SHA-256 digest and
assigned file names where available, for grouping identical results across runs. GET on the same path with /:run/:node appended
reads one saved answer. /parallel --resume ID NODE schedules just that pending
node when all dependencies remain valid. Siblings remain paused. Normal lease,
fingerprint, file revision and budget checks apply. The snapshot retains short
failure categories and per-node totals for dispatched calls. Estimates use
prompt length divided by four (rounded up) and 1000 output tokens. When a
completed call lacks costUsd but reports valid input and output counts, Core
uses estimateCostUsd with the resolved model and usage counters. Positive
tariff estimates are accumulated as tokenEstimate and estimatedCalls, separate
from the preflight forecast and reported charges. They never reopen budget
admission. The history shows unconfirmed prices explicitly. Missing
prices flag incomplete totals. A budgeted review stops on an unpriced network
failure before an automatic retry.

For a review graph, /parallel --journal ID returns a JSON report in the
original chat without calling a model. It includes up to 256 events from
the last seven days. The stored report contains numeric node positions,
attempt numbers, timestamps, state and elapsed time. Detailed reports add
token counts and cost. It never includes prompts, model output or file text.
Off suppresses these events, independently of the recovery checkpoint.

Detailed events include the turn ID, node ID, prompt block identifiers, revisions
and usage. Tool payloads are omitted. Usage reporting is independent of logging.
A review may retry once after 1500 ms on specific early connection failures
before activity or usage. A write with uncertain outcome needs reconciliation.
The default elapsed limit is one hour. For a review graph, /parallel --status ID reads progress
without calling a model. /parallel --resume ID restores a non-lean graph and
only dispatches unfinished nodes. For /lean, submit the original graph with
a resume field. The fingerprint covers the normalized graph, model, provider,
permission mode, disabled and required context, lean flag and source revisions.
It does not detect changes in project files. Use a fresh run after code changes.

A conditional SQL update claims a 90-second lease. Core renews it every 25
seconds. An expired owner cannot update the checkpoint. An unfinished active
attempt after lease loss marks cost as unknown, blocking further budgeted
admissions. Completed results do not bill again on resume. Checkpoints expire
after seven days of inactivity and are purged on the next claim. Recovery is
explicit and limited to read-only graphs. Write stages are never replayed.


В Make мод «Тестирование UI» сохраняет assistantMode=make и маркер make-ui-test в disabledContext. В routes/rest.ts инспектор получает make-ui-qa через instructionsForMakeTesting. В turns.ts для временных этапов Core передаёт эту инструкцию в makeFlowClient, который добавляет её только к проверке UI. Она охватывает общие компоненты, CSS-переменные, мобильную раскладку, перекрытия и разные размеры экрана.

Временные этапы Make (apps/server/src/makeFlow.ts, turns.ts) определяются по текущему запросу в беседе Make без required-only и делегирования. Постоянный мод беседы не меняется. Ручной выбор тестирования имеет приоритет над командами. Этапы запускаются с sessionId=null, их сессии не сохраняются в разговоре.

- `/ui проверь форму` запускает тестирование. Отсутствие браузерного MCP или отключённая инструкция блокирует этап.
- `/make-ui добавь форму` запускает разработку, затем UI с результатом разработки. Явный план исключает запись и последующий запуск UI. Запрос уточнения останавливает переход. Большая переделка может сначала попасть в автоматическое планирование.
- `/parallel проверь код формы || проверь форму в превью` запускает два независимых вызова. Первый выполняет ревью, второй проверяет UI. Без разделителя обе проверки используют общее задание. Для обоих Make MCP получает ro=1, remote отключён. Браузер подключается только к UI. Результаты выводятся в порядке ревью, UI. Отмена распространяется на оба активных вызова.
- Префикс `/lean` или «Сократи контекст» включает фильтрацию на один запрос. leanOmissions по ключевым словам исключает необязательные историю, макеты, браузер обычного Make и отдельные встроенные инструкции. Элементы Required из этой фильтрации исключены. Ограничения инструментов этапа действуют независимо от оптимизации.
- Без команды распознаются отдельные формулировки, например «Добавь кнопку и протестируй» и «Параллельно проверь код и UI». Остальные запросы без маркера тестирования и без оптимизации идут обычным путём.

Ход собирает системный текст сам (`turns.ts`), а инспектор — сборщиком
`prompt/contextBlocks.ts`, поэтому любое правило, живущее только в `turns.ts`,
делает предпросмотр враньём. Два таких правила вынесены в общий код:

**У разговора два основных режима наполнения хода: `Workspace` и `Chat`.** Встроенная конфигурация `Required` использует `Chat` и маркер `required-only`, но её базовый набор хранится отдельно в `Settings.requiredContextItems`. Все остальные встроенные моды (`Workspace`, `Chat`, `Make`, `Console`) и пользовательские моды наследуют этот набор: включённый в `Required` источник нельзя выключить в наследнике, а серверный снимок и сборка хода игнорируют сохранённое выключение такого источника. Изменение `Required` поэтому сразу меняет эффективный контекст всех наследников без переписывания разговоров. Сам активный `Required` динамически выключает все остальные настраиваемые источники; непереключаемые правила приложения, история и текущий запрос сохраняются. Поле
`Conversation.assistantMode` хранится в `conversations.assistant_mode`; legacy-
разговоры читаются как `workspace`. `Workspace` сохраняет прежнее поведение: в
ход могут попасть проект, задача, персонализация, БЗ, навыки, машина, MCP и
инструменты. `Chat` оставляет только историю/текущее сообщение и инструкции:
`turns.ts` не собирает остальные блоки, не резолвит машину, не выдаёт MCP URL и
запускает исполнителя с `textOnly: true`. Смена режима сбрасывает сохранённую
сессию движка и её context usage, иначе `Chat` продолжал бы помнить Workspace-
контекст предыдущих ходов. Снимок использует тот же `isWorkspaceAssistantMode`:
в Chat предпросмотр строится только из инструкций, а все дополнительные
источники отмечаются как не входящие в следующий ход. Пункт `assistant-mode`
информационный и переключается отдельным селектом `Modes`, а не тумблером
контекста. В PIARA-навигации `Modes` не выводит дублирующую карточку
`context-selected-group`: в группе остаётся только выбор режима. Доступность
`browser:*` снимок считает по эффективным account capabilities после фильтрации
deployment manifest и по включённому транспорту Web Reader — тем же условиям,
что реальный ход. Для Make-превью browser MCP доступен независимо от обычного
тарифного Web Reader, если транспорт превью включён.
Карточки
«Как будет запущен ответ» и «Итоговый текст для модели» принадлежат группе
`Full system message` и показываются только после её выбора. Динамический
предпросмотр «Что добавит база знаний» вынесен в отдельную группу
`Knowledge base`. Отдельной группы `AGENTS.md` в навигации нет: пункт
`agents-chain` и явное чтение цепочки с машины находятся в `Where the assistant
is` рядом с машиной и рабочей директорией. При выбранной группе инспектор не
подмешивает общие карточки, фильтры и диагностику других групп; полный набор
остаётся только в `Overview`.

- **фильтр инструкций по виду чата** — `instructionsForAssistantKind`
  (`@voicechat/shared`): в «Консоли с ассистентом» не уходит подсказка про
  терминал (он уже открыт справа), в Make — про терминал и заведение задачи.
  Раньше два `.filter` стояли в `turns.ts`, и инспектор обещал подсказки,
  которых в этом чате не будет;
- **блок «Контекст задачи»** — `taskContextBlock`: иерархия, этап, машина и
  папка, описание и критерии приёмки, макеты. В чате задачи это самый большой
  блок после истории, и в предпросмотр он не попадал вообще. Выключается
  отдельным тумблером `task-context` (ход его проверяет), а не вместе с
  проектом: постановка бывает длинной, а привязка к проекту нужна и без неё.

- **контекст проекта Make** (токены темы из `styles.css` и открытые комментарии
  к макету) — `makeWorkspaces.promptContext`. Читается с диска, поэтому снимок
  получает его готовой строкой: сам `contextSnapshot` синхронный, а роут —
  `async`. Выключается тумблером `make-context`, который проверяет и ход.

**Источники макета в чате задачи видны пунктом `mcp-make-design`.** Ход
подключает read-only Make-источники по `task_designs` связанной задачи
(`turns.ts`, `buildTaskMakeSources`) — модель читает файлы макета, не будучи
Make-ассистентом. Тумблера нет (замок `kind`: источник даёт привязка задачи),
записи нет ни в каком режиме. Появился этот пункт после чужого коммита
`fe892d1b`: новое условие в ходе снова пришло без пункта в снимке — правило
«добавляешь в ход блок или инструмент — заведи пункт в снимке тем же коммитом»
работает, только если его помнить.

**Режим «Только планирование» делает инструменты вида чата read-only, и снимок
это говорит.** Ход подключает консоль, Make и канбан с `&ro=1`
(`turns.ts`): чтение работает, запись отклоняется. Пункты `mcp-console-pty`,
`mcp-make-files`, `mcp-kanban-board` несут флаг `readOnlyInPlan`: в details
всегда стоит «В режиме планирования: только чтение», а при действующем плане
объяснение дополняется фразой «запись отклоняется». Браузер превью так не
ограничен — у него флага нет.

**Хинты исполнителя CLI перечислены в `omitted` с размерами.** Раннер
приклеивает к промпту свои системные хинты (машина/без машины, инструменты БЗ —
`kbToolHint`, браузер превью — `previewToolHint` ≈661 токен, Make —
`MAKE_ASSISTANT_HINT`, консоль, канбан — `KANBAN_ASSISTANT_HINT`). Их условия
снимок знает (машина, `kbMode`, `assistantKind`, привязка к проекту), а для
текстов из shared называет и размер — раньше «полный просмотр» молчал о
заметной части того, что читает модель. Тексты, живущие в раннере (remote,
консоль, executionDisabled), названы без размера.

**Движок-исполнитель виден до отправки.** `resolveLlmEngine` в снимке — тот же,
что в ходе: закреплённый в разговоре/проекте движок, недоступный роли или
выключенный, молча заменяется дефолтным. Пункт `llm` показывает исполнителя в
details («встроенный запуск CLI на сервере», когда реестра нет), а замена даёт
предупреждение — раньше это было видно только по логам исполнения.

**Снимок обязан повторять правила хода целиком, включая исключения.** Три
места, где он их не повторял (найдено аудитом круга 24):

- **режим доступа в Make-чате.** Ход не понижает режим до «плана» без машины
  (`makeOnlyExecution` в `turns.ts`): инструменты `make_*` машины не требуют, а
  нативный plan-режим CLI их глушит — вместо понижения запрещаются встроенные
  инструменты (`MAKE_ONLY_DISALLOWED_TOOLS`, с 2026-09-04 — при любой роли).
  Снимок понижал, и обычный пользователь читал «Только планирование», пока ход
  правил файлы проекта;
- **права на движок.** Ход берёт первый разрешённый провайдер, если выбранный
  пользователю закрыт (`isProviderAllowed`/`firstAllowedProvider`; права —
  deny-list, запись `modelId: '*'` закрывает движок целиком). Снимок показывал
  сохранённое значение, то есть обещал codex тому, у кого он запрещён;
- **алиас модели.** Снимок приводит модель Claude к ID пункта меню
  (`normalizeClaudeModel`): старое сохранённое «opus» показано как «opus[1m]».
  Ход отправляет исполнителю точное имя версии (`claudeModelAlias`).

**Тумблер базы знаний сильнее настройки разговора — и в ходе, и в снимке.**
`turns.ts` считает `kbMode = disabled.has('knowledge-mode') ? 'off' : …`, а
снимок долго брал режим только из разговора: выключенная тумблером БЗ
показывалась работающей, и пункты `mcp-kb-*` оставались «доступны», хотя ход их
не подключает. Выключение БЗ — это эффект `tool`, а не `prompt-block`:
статического блока у неё нет (автоконтекст зависит от текста сообщения), зато
инструменты не подключаются вовсе. Инвариант «тумблер отнял инструмент»
принимает оба способа: явный запрет через `--disallowedTools` и неподключение
сервера.

**Инструменты модели зависят от вида чата, и список должен это отражать.**
Кроме `mcp__remote__*` (машина) и `mcp__kb__*` (база знаний) ход подключает
`mcp__browser__*` в чатах с превью (включая Make), `mcp__console__*` в «Консоли с
ассистентом», `mcp__make__*` в Make и `mcp__kanban__*` в ходах панели
ассистента. В снимке это пункты `mcp-browser-preview`, `mcp-console-pty`,
`mcp-make-files`, `mcp-kanban-board` с замком причины `kind`
(`CONTEXT_LOCK_TEXT.kind`): тумблера у них нет, набор решает вид чата. Условия
доступности в снимке повторяют условия в `turns.ts` — появится новое семейство,
его надо завести в обоих местах.

**Живая сессия движка не отменяет постоянную часть.** При `resume` в промпт не
пересобирается только история: проект, задача, персонализация, инструкции и
Make-контекст приклеиваются к сообщению **каждым ходом** (`turns.ts`, строки
после `basePrompt = sessionId ? …`). Модель их уже видела, а платит за них
пользователь, поэтому снимок говорит об этом прямо — в объяснении пункта
«История разговора», в строке `omitted` и предупреждением, когда постоянная
часть больше тысячи токенов. Сводка экрана добавляет цену повтора за прошедшие
ходы (`costUsd × turnSizes.length`); нет прайса — нет и суммы.

**Динамику хода снимок не выдумывает, но и не замалчивает.** Блоки, которые
собираются в момент отправки, перечислены в `promptPreview.omitted`: режим
вопроса и режим плана у Make (зависят от `permissionMode` и размера запроса) и
режим канбан-ассистента (снимок доски приходит из панели, а не из настроек).
Показать их «как будет» нельзя, а молчать нельзя тем более: человек видит их
следы в ответах.

Правило на будущее: добавляешь в ход блок или условие — клади его в
`contextBlocks.ts`/`shared` и зови из обоих мест. Иначе инспектор перестаёт
отвечать на вопрос, ради которого сделан.

## Генерация картинок для студии (2026-09-12)

На стенде Context в поле рисования Студии префикс `/mode "Имя мода" описание`
выбирает для одного нового рисунка закреплённую или унаследованную модель
Codex мода Chat. Допустим и ID вместо имени. LocalImageStudioCore проверяет
права Студии, каталог Codex и ограничения пользователя и установки до вызова.
Неоднозначное имя, цепочка команд, недоступная модель, редактирование и
референсы в этом режиме отклоняются. Мод определяет только модель. Клиент
получает задание без префикса, со статической инструкцией SVG, без инструментов
и истории. Sharp превращает результат в PNG. По умолчанию размер 1024×1024,
при наличии targetSize обе стороны должны быть целыми от 1 до 4096.
Этот путь не требует поддержки входных изображений.

Далее описан стандартный путь без префикса мода.

`apps/server/src/imageStudioBridge/generator.ts` — один ход codex без сессии.
Три обязательных условия, без любого из них модель отвечает текстом и ран
падает «AI не вернул файл изображения» (сниппет ответа уходит в лог сервера с
префиксом `[image-studio]`): (1) исполнение разрешено —
`permissionMode: 'acceptEdits'` (sandbox workspace-write), потому что CLI-модель
рисует PNG только скриптом (Pillow/ImageMagick); `executionDisabled` здесь
нельзя — с ним codex честно отказывается создавать файл; (2) `cwd` =
`profileHome(userId)` — модель просят сохранить результат в текущей директории
и назвать абсолютный путь, а `readGenerated` читает его через
`runnerFs.readFile`/`readUserFile` с корнем в профиле; (3) в промпте —
`IMAGE_HINT` из shared: формат fenced-блока ```image модель сама не знает и
без подсказки вставляет markdown-ссылку, которую `parseImages` не берёт.
Правка выбранной картинки — тот же ход с вложением исходника (attachments);
генерация может получить до 4 референсов (`references` в generate) — файлы
галереи уходят вложениями reference-N-<имя> с подсказкой «повтори стиль и
палитру, не копируя композицию».

Localized retouch sends the crop, monochrome mask, and optional references as
inline attachments. The generated prompt names their exact `/studio/...`
`serverPath` values so attachment preparation can substitute paths that the
selected local or HTTP runner can actually read. The Image Studio service then
composites the returned crop through the original mask and preserves every
pixel outside it.
Обычный ход чата студии (assistantKind `images`) получает блок «Студия
картинок» через `deps.studioContext` в turns.ts: список галереи (до 30 файлов
с промптами) и правило «покажи результат fenced-блоком image с абсолютным
путём — иначе он не попадёт в галерею»; сам захват делает
`captureStudioImages` после done (сквозной цикл проверен живьём: модель
нарисовала в чате → файл появился в галерее с бейджем «новое»).

Since 2026-09-12, an `images` turn also receives the conversation-scoped Image
Studio MCP URL. Claude registers it as the `image_studio` HTTP server and allows
the shared `IMAGE_STUDIO_TOOLS`; Codex receives the equivalent `-c mcp_servers`
arguments. Both runners prepend `IMAGE_STUDIO_ASSISTANT_HINT`, which tells the
model to list and visually open files first, use localized retouch for people
and objects, extract/edit/place isolated objects, and restore versions without
destroying history. Plan turns receive the same endpoint with `ro=1`, enforced
again by every mutating MCP handler.

### Price table and model hints (2026-11-17)

`packages/shared/src/pricing.ts` follows the official pages
(<https://platform.claude.com/docs/en/about-claude/pricing>, <https://developers.openai.com/api/docs/pricing>).
Claude rows are ordered: a version row (`claude-sonnet-5-5`) stands before its family row, and the first
match wins. A bare alias (`fable`, `opus`, `sonnet`, `haiku`) is priced as the model the runner CLI
resolves it to, so the alias moves to a new row together with the `CLAUDE_CLI_VERSION` pin of the LLM
runner; the hints of `CLAUDE_MODELS` in `types.ts` change in the same step. With Claude Code 2.1.358
(runner 0.3.32) the aliases resolve to Fable 5.2, Opus 5.6, Sonnet 5.6 and Haiku 5.5; 5.6 costs the same as 5.5.
`LAB_MODELS` also keeps the 5.5 IDs so saved experiments stay repeatable (2.1.326 gave Opus 5.5 and Sonnet 5.5, 2.1.274 gave Fable 5.1, Opus 5,
Sonnet 5 and Haiku 4.5 and rejected `claude-opus-5-5` / `claude-fable-5-2`). `cacheWrite` is the 1-hour
rate because Claude Code writes its prompt cache with the 1-hour TTL (checked against `total_cost_usd`
of real turns). Only Haiku 5.5 has a long-prompt premium among Claude models (over 100K tokens,
`contextTier: 'long'`); GPT-5.5 and GPT-5.4 have long-context rates above 272K input tokens. Codex
models do not know their exact version, so a model check must read the turn metadata, not the answer.

### Real model of a turn, `default` alias, Required exit, provider switch (2026-11-18)

**Real model (`TurnMeta.resolvedModel`).** `meta.model` of a Claude turn is the alias the user picked
(`haiku`, `sonnet`, `default`, `opus[1m]`, `fable`); the price estimate and other code rely on it. The
model that really answered is saved separately as `resolvedModel`: `turns.ts` takes it from the
`system/init` event (`ClaudeInitInfo.model`), and `parseTurnMeta` in `streamJson.ts` overrides it from
the result's `modelUsage` when exactly one key remains after skipping Haiku (the CLI's helper model).
A stopped or interrupted turn keeps the init value. Codex does not report a resolved model, so the
field is absent there. The field travels with the message meta to every client; a mismatch between
`model` and `resolvedModel` means an alias was served and billed as another model.

**`default` alias.** `CLAUDE_MODELS` shows `default` as «Default (Fable 5.2)» with the hint `Fable 5.2`,
and `CLAUDE_PRICES` prices the bare `default` like Fable 5.2. When the runner CLI changes what
`default` resolves to, update the label, the hint and the price row together.

**Leaving Required.** The client applies Required by disabling every configurable block one by one and
then setting the `required-only` marker; on the way back it removes the marker and re-enables only the
items of its new snapshot, which lists fewer items in Chat. The server therefore owns the cleanup:
`setConversationContextEnabled` clears the whole disabled list when the marker is removed (while the
marker is set no other item can be toggled, so the rest of the list belongs to Required). A preset
chosen instead writes its own list afterwards; the chat-settings patch and `context-copy` apply the
marker first for the same reason. A custom disabled list that existed before Required is not kept:
the client overwrites it before the marker is set.

**Provider switch and thread resume.** A conversation has one session slot (`claudeSessionId`, with a
`claude:`/`codex:` prefix). Every turn writes its own session there, so a Codex turn that follows a
Claude turn finds a foreign id, starts a fresh thread and gets the whole stored history as the prompt.
This is identical on a model-API stand and with a direct runner (pinned by a test in `turns.test.ts`)
and is intentional: the earlier Codex thread never saw the turns of the other provider, and resuming
it would silently drop them from the model's context. Cached input seen on such a turn is the
provider's prefix cache, not a resumed thread. Resuming would need a per-provider thread slot with a
watermark of the last message the thread saw, a catch-up prompt for the missed turns, and
invalidation at every place that resets the session (edit/delete, context toggles, summary reset,
Stop on a model-API stand, lost thread); OpenAI's prompt cache is also per model, so switching between
Codex models gains little. Consecutive Codex turns resume the thread, also across Codex models.

A failed Claude `result` event has no `result` text: `parseStreamJsonLine` takes the reason from its
`errors` list. Without it a missing `--resume` session surfaced as the bare «Claude вернул ошибку»
and the lost-session retry of a model API application never matched. HTTP 429
`concurrency_limit_exceeded` from a model API is shown as `MODEL_API_BUSY_MESSAGE`.

A model API stand with `VC_CHAT_TEXT_ONLY=true` stays tool-free even when the provider relays tools:
Make then keeps the text file protocol (`makeTextFiles.ts`). Before this the transit switched the text
protocol off while text-only switched the tools off, so Make had neither.

After a background Stop of a public chat run (`chatTextOnly` with accounting) Core also forgets the conversation thread, as it does for model API runs: Codex reports thread-cumulative usage, and resuming the stopped thread charged the rest of the stopped answer to the next one.

## User message mark in workspace prompts (2026-12-24)

A workspace turn sends one prompt: the user's message first, then the instruction blocks and hints
(tens of kilobytes). `USER_MESSAGE_MARK` (`apps/server/src/turns.ts`) opens that prompt and names
the first part as the current task. Without it smaller models answered a short statement of the
user («запомни решение…», «даю постоянное разрешение…») with «готов работать, что нужно сделать?»
— they read it as part of the rules that follow. Laboratory on production: 0 of 6 without the mark
and 12 of 12 with it. Text-only turns are not affected: there the instructions travel as
`systemPrompt`, and the runner (0.3.24) marks the user message itself for Codex.

The mark must not start with a dash. The runner passes the prompt to Claude CLI as an argument of
`-p`; release 0.1.782 opened the prompt with `---` and every Claude workspace turn failed with
«unknown option» until the rollback to 0.1.781 (six minutes on production). Check a prompt change
on a Claude model and on a Codex model before release: the lab variant `extraInstructions` puts
text at the very start of the prompt and reproduces this.

### Local direct models after the selection of 2026-12-24

`gemma-4-31b-direct`, `gemma-4-26b-a4b-direct`, `gemma-4-12b-direct`, `gemma-4-31b-mlx-direct` and
`gpt-oss-20b-direct` left the catalog (`CLAUDE_MODELS`) after the selection
on m5: 22 models on 14 operator tasks, twice each, then four parallel streams. The working model is
`qwen-3.6-35b-a3b-direct` (26 of 28, 5.2 s a task, 16.9 tasks a minute on four streams, 60 GB);
`gemma4:26b-a4b` passed 17 of 28. Only the working model and `gemma4:31b-it-qat` (CLI entries) stay installed on m5. Price rows and seeds of the removed ids stay so old turns keep their
cost; a conversation that still names a removed model falls back as for any unknown model.

Local models name their engine in the label («… — Ollama на m5») and the exact Ollama tag in the hint
(`qwen3.6:35b-a3b`, `gemma4:31b-it-qat`): they are not Claude models even though two of them are listed
under the `claude` provider. One stream gives about 17 tasks a minute on m5 and 2–4 streams give the same
total (15.5–16.9), so parallel streams only share the GPU; a Gemma turn evicts qwen from memory and a qwen
turn started meanwhile fails with «не прислал первое событие модели за 90 с».

Both Gemma entries (`claude:gemma-4-31b`, `codex:gemma-4-31b`) left the catalogs the same day (owner):
an answer took about 200 s and a Gemma turn evicted qwen from the memory of m5. The only local model is
`qwen-3.6-35b-a3b-direct`; `VC_M5_MODELS` on the runner and the Gemma sections above are history.

2026-12-28: `qwen-4-35b-a3b-direct` (`qwen4:35b-a3b-nvfp4`) and `inkling-2-mini-direct`
(`inkling-2-mini:26b-a5b-nvfp4`) replaced Qwen 3.6 in the catalog (owner). A local model is offered only when
four places agree: `CLAUDE_MODELS` in shared, the shared archive pinned by Core UI, `VC_CHAT_MODELS` of the
deployment and `VC_M5_DIRECT_MODELS` of the runner. The old price row stays for old turns.

## Dispatcher choice and the main-model catalog

The dispatcher continues to receive scenario and skill descriptions. For the main model, `apps/server/src/prompt/chatInstructionFilter.ts` passes its selection and the server rollback decision to Shared. `shortCapabilityCatalogEnabled()` in `apps/server/src/prompt/capabilitySource.ts` is enabled by default; only the literal environment value `VC_SHORT_CAPABILITY_CATALOG=false` restores the full catalog after a selection. A skipped or failed dispatch produces no selection and therefore also keeps the full catalog.

### Built-in «Веб» mode (2026-12-31)

`prompt/webMode.ts` holds the instruction `web` («У тебя есть доступ в интернет…», builtin id
`builtin.mode.web-access`). It is added only when web tools are connected (`webEnabled`):

- **Chat** includes it together with the inherited Required sources;
- **«Веб»** (`mode:web`) is Required plus this instruction: `POST …/context-configuration` with
  `{requiredOnly: true, web: true}` stores `required-only` and the marker `web-mode`;
- **Required** leaves it out, Workspace and Make do not get it.

A person can turn it off as the snapshot item `instruction-web`. `web_fetch` takes one `url` or up to 10 `urls`.
Models on our own machines (`gemma-*` and every `*-direct`, see `needsWebSearchTool`) get `web_search` from Core,
because they have no provider search. A public site needs `PUBLIC_MODEL_API_WEB=true`; without it the model
honestly answers that it has no internet access.

