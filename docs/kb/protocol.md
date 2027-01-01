---
updated: 2026-12-25
checked: e62ab2c71

title: Контракт клиент↔сервер (REST, WS, мосты)
aliases:
  - release-disk-preflight
areas:
  - apps/server/src/playwrightReaderBridge
  - packages/shared/src/androidRelease.ts
  - packages/shared/src/makeDesktop.ts
  - packages/shared/src/protocol.ts
  - packages/shared/src/fileStorage.ts
  - packages/shared/src/threadCost.ts
  - packages/shared/src/chatContract.ts
  - packages/shared/src/index.ts
  - packages/shared/src/ipc.ts
  - packages/shared/src/release.ts
  - packages/shared/src/releaseDisk.ts
  - packages/shared/src/kb.ts
  - packages/shared/src/kbService.ts
  - packages/shared/src/agentProtocol.ts
  - packages/shared/src/devStand.ts
  - packages/shared/src/devProcess.ts
  - packages/shared/src/llm.ts
  - apps/server/src/ws.ts
  - apps/server/src/routes
  - apps/server/src/github
---

# Контракт клиент↔сервер (REST, WS, мосты)

## User memory REST API

The separate [memory API](server-internals.md#user-memory) uses
`MEMORY_FACTS_PATH` (`/api/memory/facts`). GET accepts `scope`, `category`
and a literal case-insensitive text query `q`. POST returns 201. For
`/:id`, GET includes revisions newest first, PUT takes `text` and
`expectedRevision` (409 on conflict), and DELETE returns `affected` pairs
of ID and revision. All operations use the authenticated owner. Inaccessible
IDs return 404 even when the caller can use a project fact during a turn.

GET `/api/studio/memory` lists the owner's archived and revoked facts.
POST `/api/studio/memory/:id` takes `action` (archive, revoke, delete or restore)
and a positive integer `expectedRevision`. An invalid body returns 400.
Only archived facts can be restored. An inaccessible or deleted fact returns
404. A blocked restore returns 409 with a reason. The response includes
parent revision changes in `changed` and a `report` when a test ran.

GET `/api/studio/freshness` takes `itemId` and an optional `revision`.
GET `/api/studio/freshness/reports` requires both. These routes allow
administrators and creators of non-builtin shared modes.

GET and PATCH `/api/memory/settings` read and update the caller's switches,
excluded categories and category durations. Omitted fields survive PATCH.
GET and PUT `/api/admin/memory/retention` require an admin and use
`{ maxRetentionMs: number | null }`. Expired facts disappear from searches
and return 404 by ID.

POST `/api/memory/consents` takes `factId`, `revision`, `recipientProjectId`,
`fields` (text and optionally category) and `expiresAt`. It returns 201 with a
pending consent. GET lists the caller's consents. Under the same path,
GET `/:id` reads one consent, POST `/:id/publish` attempts publication and
DELETE `/:id` revokes consent. The response distinguishes cancelled work
from published copies requiring review.

## Studio knowledge and experience

POST `/api/studio/knowledge/search` accepts optional `projectId`, `q`, `task`
and `explicitKeys`. Omit `task` to browse current revisions, including
disabled entries. GET `/api/studio/knowledge/:id` returns the revision list.
Include the project ID in the query for project entries. POST
`/api/studio/knowledge` uses `expectedVersion: 0` for creation and the ID
plus current version for edits. POST `/api/studio/knowledge/:id/transfer`
publishes a personal revision to a project or system scope. Conflicts return
409 and inaccessible entries return 404.

GET `/api/studio/experience/:conversationId` returns counts, examples and
analysis candidates. POST `/api/studio/experience/corrections` takes
`conversationId`, `turnId`, `attempt` and `messageId`. Duplicate links are
idempotent. See [server internals](server-internals.md) for evidence rules.

### Skill proposals and moderation

Under `/api/studio/skills`, POST `/preview` takes a `StudioSkillMethod` and
returns the generated text, audience and policy flag. POST at the root takes
`StudioSkillProposal` with a personal knowledge ID and version. An optional
Lab experiment supplies evidence. GET `/mine` lists proposals and submission
states. GET `/:id/history` returns the owner's revisions and source references.

POST `/:id/submit` requires the exact text, `audience: "everyone"`, the current
`expectedVersion`, consent, material rights and a separate aggregates choice.
Missing permissions return 403, inaccessible records return 404 and stale
versions return 409. The submission has its own ID. Admins use GET `/admin`,
GET `/admin/:id/history` and POST `/admin/:id` with a version, reason and
one of `verify`, `publish`, `reject`, `dependency` or `rollback`. GET `/library`
projects published methods. POST `/recommendations` accepts a
`StudioSkillRoutingQuery` and returns ranked eligible methods.

## AI Studio scenario REST

`GET /api/studio/items?type=scenario` supports `scenarioView=favorites` and
`scenarioView=mine`. Filtering precedes pagination. The latter includes owned
items and items with a saved personal example.

`GET /api/studio/scenarios/<encoded item id>` returns examples, runs and an
optional cart plan. POST accepts `favorite`, `save`, `draft` or `run`.
Save and run require the card's `scenario.revision`. A stale revision or
nonempty draft returns 409. Run evidence is either a temporary conversation
ID and marker or a sequence of cart observations. See the
[server checks](server-internals.md#ai-studio-scenarios).

## Studio plan REST API

GET `/api/studio/plan` returns the current document. GET `/api/studio/plan/versions`
returns full revisions newest first. Under the same root, POST `/import` replaces
sections or restores a saved revision. PUT `/tasks/:number` accepts status or evidence
with a required expectedVersion. A stale write returns 409. GET and POST
`/tasks/:number/remarks` list and create remarks. PATCH `/tasks/:number/remarks/:id`
edits text or status. Remark writes advance the document version.
See [storage and restoration](server-internals.md#studio-plan-and-remarks).

## Studio HTTP contracts

`routes/studioBuiltinItems.ts` exposes admin-only `/api/studio/builtin-items`.
GET returns `{ items }` summaries; GET `/:id` adds effective/default text
and newest-first history. PUT requires `{ text, expectedRevision, comment? }`;
POST `/:id/rollback` accepts optional revision (omission selects the previous
revision); DELETE `/:id` has no body and appends a reset revision.
All mutations append history and return the refreshed detail. Revision races
return 409 `revision_conflict`; validation returns 422
`{ error: "validation", reason }`; unknown IDs return 404. Non-admins receive
403, missing users or users requiring a password change receive 401.
Responses use private, no-store. Limits are 8192 UTF-8 bytes for descriptions,
65536 for other texts, and 1000 characters for comments. Required markers must
remain; descriptions reject unknown template markers. See
[built-in runtime](server-internals.md#built-in-text-runtime).

`routes/rest.ts` exposes owner-scoped GET routes under
`/api/conversations/:id/turns/:turnId`: `/stages`, `/snapshot`,
`/snapshot/diff` and `/stages/:stageId/snapshot`. Snapshot routes accept
a positive integer attempt and return private, no-store; absent snapshots are
404. `POST /dispatch/recheck` computes diagnostics from stored candidates
without changing execution. Invalid options return 422 and unavailable decisions
409. `routes/lab.ts` adds `POST /stages/:stageId/replay` and GET
`/comparison`, `/replays`; replay creates a laboratory run and returns 201.

Shared-mode creators alone can GET/PUT `/api/shared-modes/:id/block-order`,
GET its `/history` and POST `/rollback`. Writes require the mode's version;
conflicts are 409 and invalid permutations 422. Lab validation and budget
confirmation are described in [Administration](admin-app.md#laboratory-budgets-replay-and-comparison).

`GET /api/studio/usage` is scoped to the authenticated user. It accepts
scope work/lab, period, timezone, item/project/kind and sort filters;
invalid filters/intervals return 400. Explicit from/to are epoch milliseconds.
The route validates a maximum 31-day explicit interval; named periods are
resolved by the report calendar. `studioRuns.ts` registers this route.

## Studio stage graph model validation

For model executors, `POST /api/studio/graphs/run` accepts either a provider-specific
catalog ID or a unique alias in `nodes[].executor.model` and normalizes it before any
branch starts. An unknown name returns 422 `unknown_model` with `nodeId`, the submitted
`model`, the provider catalog in `choices`, and `detail`; a non-unique alias returns
422 `ambiguous_model` with the same fields and only the matching IDs in `choices`.
A known model blocked by user or deployment policy returns 403 `model_unavailable`.
See [server admission](server-internals.md#studio-stage-graph-model-admission).

## Studio shared-mode release API

Under `/api/studio/releases/:modeId`, the system-administrator who owns a shared mode can create and read a release plan. `POST /jobs` assigns an accessible user to a version; `POST /actions` records a result or isolation breach and performs expansion, rollback, or resume. Plan and action validation errors are 400, forbidden management is 403, and conflicts such as duplicate jobs, insufficient samples, stopped releases, or incompatible revisions are 409. Management authorization runs in the route `preHandler`; job assignment uses the mode's normal access rules. The complete request and response types are defined in [`packages/shared/src/studioReleases.ts`](../../packages/shared/src/studioReleases.ts).

A plan fixes the candidate and control users, staged audience sizes, minimum sample, regression limits, and rollback-or-close policy before launch. Expansion requires enough completed candidate and control results for the current stage. Isolation stops assignment immediately. Rollback restores a compatible previous revision or closes the release; resume requires a newer mode revision and a matching successful Lab run performed after the stop. See [server behavior](server-internals.md#studio-shared-mode-change-management).

## CLI folder setting

`PATCH /api/conversations/:id` accepts a boolean `cliFolder`. To enable it,
supply or retain an explicit machine ID and absolute `workdir`. Core returns
400 for an invalid flag or missing folder configuration and 403 if
`canUseAgent` denies the machine in this conversation. The PATCH response
and the conversation in GET expose the saved flag. Send `false` to disable it.
In this mode `GET /api/conversations/:id/agents-chain` only checks the
working directory's own `AGENTS.md`.

## Conversation assistant mode

`POST /api/studio/stages/add-to-cart` accepts `StudioCartRequest` and returns `StudioCartDecision`. Without `operationId` it plans only. Ambiguity returns `clarify` with an empty stage list. A UUID requests execution, which requires a configured provider. Unavailable modes and projects return HTTP 403 with an `error` code (`cart_mode_unavailable` or `cart_project_unavailable`). Missing project or edit grants return `cart_projects_disabled` or `cart_edit_disabled`. Only owners may edit (`cart_edit_requires_owner`). Text-only execution returns 403 `cart_text_only`. A provider declining the operation yields 403 `cart_context_unavailable`. A missing provider yields 503 `cart_execution_disabled`. An explicit store plan ignores the project selection. See [server behavior](server-internals.md#mode-capabilities-instructions-skills-scenarios-dispatcher-2026-12-25).

An admin can save `{ "assistantMode": "operator" }` with
`PATCH /api/conversations/:id`. Reloading `GET /api/conversations` returns the
stored mode. To apply a mode and its disabled items together, use
`POST /api/conversations/:id/context-configuration`. Without a shared mode, both writes check the
current Identity role for `operator` and return HTTP 403 after demotion, even
with a previously issued admin token. The regression in
`routes/rest.conversationSettings.test.ts` checks both denials and reads back
the unchanged mode. This setting is independent of the project's
`operatorAssistant` policy.

`GET /api/shared-modes` lists unarchived modes available to the caller. POST creates a

An active mode owner can preview local rules with `POST /api/shared-modes/:id/routing`
and a JSON body `{ "text": "..." }`. The response is a `DispatchDecision` with
`routing` even when live fast routing is off. A missing mode, missing capabilities
or a different owner returns 404. Blank, non-string or over-32000-character
input returns 422. Live decisions appear in the dispatcher stage of
`GET /api/conversations/:id/turns/:turnId/stages`.

`GET /api/shared-modes` lists modes available to the caller. POST creates a
mode and PUT on `/api/shared-modes/:id` checks its version. To apply one,
send `sharedModeId` and `sharedModeVersion` to context-configuration without
a preset or Required mode. An unavailable mode returns 404 and a stale version
returns 409. An active non-admin can use an available operator mode if it is
built in or its author is still an unblocked administrator. PATCH preserves
the shared mode when resending the same assistant mode.

`PUT /api/settings` applies supplied fields to the locked current record.
Omitting personalization or generated file retention preserves concurrent edits.

## Turn and request inspection

Under `/api/conversations/:id/turns/:turnId`, GET `stages` lists stages and
available attempts. GET `snapshot`, `snapshot/diff` and `request-diff` require
conversation ownership. The optional `attempt` query selects a positive integer
(default latest). Invalid input returns 400. A foreign conversation returns 404
before lookup. An absent or expired attempt returns 404 `snapshot_not_recorded`.

`request-diff` returns the Shared `RequestDiff` object directly. It compares
the saved request with the current conversation preview. It returns names,
source IDs, hashes, byte sizes, positions and item revisions without block text
or tool definitions. Check `gaps` and `toolsBasis` before interpreting equality.
A missing historical value yields `not_recorded` and prevents `identical: true`.

Under `stages/:stageId`, GET `snapshot` reads a stage, POST `replay` starts a
laboratory replay, and GET `comparison` and `replays` expose the comparison
and replay list. POST `dispatch/recheck` at turn scope rechecks the dispatcher
decision.

## Turn context quality

GET `/api/conversations/:id/turns/:turnId/context-quality` returns
`ContextQualityResponse` to the conversation owner. A missing turn, wrong
conversation or different owner returns 404.

- `perCall` reports uncached input, cache reads and writes, output, window
  occupancy and reserve. The basis is `stream`, `child` or `stage`. A stage
  fallback represents aggregate usage when the provider breakdown is missing.
- Blocks are sorted by byte size. History is separate. Shares use fractions,
  with the remaining fraction in `unattributed`. Byte estimates round up at
  four bytes per token. The response omits prompts, block titles and hashes.
- `task` sums reported usage across attempts. Its composition counts matching
  content once in `uniqueEstimatedTokens` and every appearance in
  `repeatedEstimatedTokens`. Unknown `costUsd` is null with `costReason`
  set to `missing_baseline` or `provider_not_reported`.
- Suggestions identify the call and item and provide estimated savings.
  See [server internals](server-internals.md) for thresholds and retention.

## Studio learning evidence

GET `/api/studio/learning/:conversationId/:turnId/:attempt/sources` returns
`StudioLearningSummary`. Replace the last segment with `review` to get
`StudioLearningReview` with the decision, claim verdict, matched journal
stage IDs and individual lab checks. Both responses use `private, no-store`.
An inaccessible conversation or missing attempt returns 404.

## Studio autonomy HTTP API

`GET`, `PUT` and `POST /api/studio/autonomy` are the autonomy surface defined by
`packages/shared/src/studioAutonomy.ts`. GET returns the selected policy revision
and its `operations`; there is no separate `/api/studio/operations` route. PUT
replaces a user policy, or an owned-project policy selected by `?projectId=`. POST
accepts the strict `start`, `confirm`, `step` and `stop` command union. Order and
payment confirmations are separate and become invalid when exact commerce terms,
the current step or the policy version changes. A repeated `step` with a pending
key requests an executor receipt instead of dispatching the write again.

Project access and owner-only policy updates are checked in the route's
`preHandler` after authentication. Policy denials remain HTTP 200 operation
results with journal reasons; malformed commands return 400 and compare-and-swap
conflicts return 409. The existing cart endpoint checks the same add restriction
when an `operationId` is supplied and returns 403 before execution on denial.

## AI Studio modes

`GET /api/studio/modes` returns `mine`, `archived` and `system` cards with permissions.
Under `/api/studio/modes/:id`, POST `copy` accepts `name` and `version` and returns
a new private card (201). PUT `archive` accepts `version` and the boolean `archived`.
Unavailable sources and other owners' private modes return 404. Stale versions return 409.

GET `compatibility` returns the main pin, policy revision and adaptations marked
`verified` or `stale`. PUT takes `revision` (initially 0), `experimentId`,
`mainVariantId`, `adaptationVariantId`, optional `restrictions` and `rule`.
An unverified comparison returns 422, a revision conflict returns 409. POST
`preview` takes `model` (provider:model), `text` and boolean `machine`, and returns
the selected pin and reason. Rules default off and apply only to preview.
See [comparison requirements](server-internals.md#ai-studio-modes-and-compatibility).

## Laboratory experiments

GET `/api/lab/runs` returns the caller's run journal with `runs`, `total`,
`page` and `pageSize`. Experiment detail includes the aggregate `quality`
alongside per-variant summaries. Studio check targets and dependencies
must exist in the caller's catalog or validation returns 400 `unknown_check_item`.

GET `/api/conversations/:id/turns/:turnId/diagnosis` returns an array of
`TurnDiagnosis` for the conversation owner. Each finding identifies its stage,
attempt, code, confidence and evidence. Item, experiment and replay IDs are optional.
POST to the same path plus `/:code/confirm` takes `{ replayId }` and returns
the confirmed finding. An unknown code or missing run ID returns 400.
An inaccessible or empty turn returns 404. A control that cannot establish
the correction returns 409. See [turn diagnosis](server-internals.md#instruction-laboratory-2026-12-23).

POST `/api/lab/experiments/validate` returns the cost estimate. Starting an
experiment with paid runs requires `confirmedBudgetUsd` at least equal to
`estimate.maxCostUsd`. Otherwise Core returns 409 `budget_not_confirmed` with
the estimate.

**Studio experiments.** POST `/api/studio/experiments` accepts
`{ baselineId, goal, minQuality, maxAttempts, budgetUsd }` and returns the
policy with HTTP 201. The baseline must be a finished personal chat experiment
with one variant, checks on every task and no project, live shared mode or
stage replay. Replacing a frozen policy returns 409. GET on the collection
returns `{ baselineIds }`. GET `/:id` returns the policy, baseline, diagnoses,
trials and remaining limits. The ID is the baseline Lab ID. An inaccessible
experiment returns 404.

POST `/:id/trials` requires `phase` and `confirmedBudgetUsd`. Send a Lab
`variant` for `manual`. For `stage`, also send the diagnosis's `runId` and
`source` and change just one model or capability field. For `dependents`
and `full`, send the preceding trial's `experimentId` as `previousId`.
HTTP 201 returns a trial reference. Read the experiment again for results.
The server rejects overlapping trials, exhausted limits and unmet verification
requirements with HTTP 409. See [execution and accounting](server-internals.md#instruction-laboratory-2026-12-23).

GET `/api/studio/experiments/:id/transfer/:run` returns a `StudioTransfer` draft
from a verified baseline run. Missing or inaccessible sources return 404.
Insufficient action evidence returns 409 `verified_actions_required`.

POST `/api/studio/experiments/:id/comparisons` accepts a `StudioComparisonRequest`.
Each launch requires `confirmedBudgetUsd` and returns a trial with HTTP 201.
Use its `comparison.comparisonId` for subsequent actions.

- `start` takes a plan with targets, examples, independent examples and
  `dependentModeIds`. Supply a verified `runId` or instructions for every target.
- `advance` launches the next check. Before the full suite, `recover` requires
  a failed task, the verified source and explicit `confirmStrong: true`.
- `cancel` stops the active batch. Read GET `/api/studio/experiments/:id`
  for trials, comparison progress, candidate scores and the current edition.
- `publish` takes the winning `variantId`. A changed dependent mode version
  returns 409 `mode_changed`. Send only `{"action":"rollback"}` to restore
  the preceding edition. Both operations affect this experiment only.

**Lab task inputs.**

Each task accepts an optional `history` array of up to 30 messages in chronological
order. Each object has exactly two fields, `role` (`user` or `ai`) and `text`
(1–4000 characters). An empty array and an omitted history both start with
the task's `prompt`. Invalid entries return HTTP 400 `invalid_experiment`
with a path in `detail`.

A variant may supply a `capabilities` draft. Core validates and normalizes it
with Shared's `parseModeCapabilities`. Invalid drafts return HTTP 400
`invalid_capabilities` with `variantId` and `detail`.

POST to `/api/lab/experiments/validate` previews the estimate. POST to
`/api/lab/experiments` validates project access and shared modes. For paid
runs, `confirmedBudgetUsd` must cover `estimate.maxCostUsd` or the server
returns 409 `budget_not_confirmed`. A successful start uses the caller's
billing session and returns 201.
GET lists the caller's experiments. Under `/api/lab/experiments/:id`, GET
returns details, POST to `cancel` cancels the experiment and GET on
`runs/:runId/log` returns the run log.

POST to `/api/lab/experiments/validate` returns the estimate without starting runs.
For paid runs, creation requires `confirmedBudgetUsd` covering the estimate's
`maxCostUsd`. Otherwise the response is HTTP 409 with `budget_not_confirmed` and
the estimate. The separate `budgetUsd` limits spending during execution.

`GET /api/lab/experiments/:id/acceptance` returns `LabAcceptance` with `experimentId`,
`models`, `date` (creation time in Unix milliseconds), `specHash`, `localShare`
and `costPerSolvedTask`. Missing or inaccessible experiments return 404.
`GET /api/lab/acceptance/history?specHash=…` returns `{ history: LabAcceptance[] }`
ordered by creation time and ID. Supply the 64 lowercase hexadecimal characters
from the detail response. Missing or invalid hashes return 400 `invalid_spec_hash`.
Both endpoints restrict results to the caller's experiments unless the caller
is an administrator. See [metric and hash definitions](server-internals.md#acceptance-metrics).

POST `/api/studio/mode-preview` renders a shared mode draft without applying it.
Pass a `draft` with name and assistantMode or an editable `sharedModeId` and
optional draft overrides. Omit `conversationId` to use account defaults.
Omit `blockOrder` for the stored order, pass null for legacy order, or send
each group once with rules first. The response is a conversation context
snapshot. Its `promptPreview` includes ordered blocks, text and orderRevision.
Invalid orders, disabled mandatory mode rules and unavailable models return
422. Inaccessible modes and conversations return 404.

`GET /api/conversations/:id/context-snapshot` accepts a preview mode without
saving it. In Make, the `make-ui-test` marker in `disabledContext` includes
`instruction-make-ui-qa` in the preview, as it does for the saved configuration.

## REST regression suites

The 113 cases formerly collected in `routes/rest.conversations.test.ts` are
distributed across that file and `rest.conversationMessages.test.ts`,
`rest.conversationSettings.test.ts`, `rest.conversationContext.test.ts` and
`rest.conversationAgents.test.ts`. Message tests include full-text search.
All use `restHarness.ts` with an isolated server/database per test; this
reorganization does not change REST routes, payloads or authorization.

## Make Desktop distribution

Shared defines `MakeDesktopRelease` and `MakeDesktopPlatform` in
`makeDesktop.ts`, re-exported by `index.ts`. `REST.makeDesktopLatest`,
`REST.makeDesktopDownload(platform, version?)` and
`REST.makeDesktopUpdate(file, channel?)` describe the authenticated GET API
under `/api/make-desktop`. Latest returns version, publishedAt and platform,
name, size, sha256 asset entries. Download accepts an optional stable numeric
version for recovery. The updater serves `/update/stable/:file` and
`/update/stable/vVERSION/:file`; feed references are pinned to their release.

Installer and updater asset transfers have no total-duration limit. Each upstream
hop allows 15 seconds for response headers, then 60 seconds per pending body
read; slow downstream consumption does not trigger that idle timeout. Client
disconnects cancel the upstream request. Range and partial-response headers
remain supported. See [server lifecycle](server-internals.md#make-desktop-release-adapter).

Feeds use the owner's JSON-compatible YAML representation. Unsupported channels
or missing files return 404, invalid download versions 400, invalid byte ranges
416 and unavailable/invalid upstream data 503 with a fixed error body.
See [distribution and platform identifiers](clients.md#make-desktop-release-distribution).

## GitHub

Core's `apps/server/src/github/service.ts` caches App installation tokens in
service memory by installation ID, repository and requested permissions.
Repository operations request one repository with administration, contents,
Pages, workflows and actions write permissions plus metadata read; the unscoped
administration token remains a separate cache entry. Entries are reused only
until five minutes before expiry. App configuration is captured at construction;
restarting Core after changing the App ID or private key starts with an empty
cache. Installation tokens are neither persisted nor logged.

When GitHub returns HTTP 422 for `POST /app/installations/{id}/access_tokens`,
Core GitHub REST routes return HTTP 502 with `github_token_unavailable` in both
`error` and `code`. The service error message retains the upstream HTTP 422.
A 422 from `POST /user/repos` or `POST /orgs/{org}/repos` maps to HTTP 409
with `repo_name_taken`.

Token issuance retries a network failure or HTTP 5xx once after 200 ms; HTTP
4xx is not retried. An authenticated GitHub REST 401 evicts the installation
token and retries the request with a newly issued token once. Git relay results
with a nonzero exit code and HTTP 401/authentication-failed stderr follow the
same bounded refresh policy; a second authentication failure evicts the new
token. Personal tokens are not refreshed this way. Git output masks both tokens
used during a retry. A repeated REST 401 becomes `github_token_invalid`; a
repeated git authentication failure is returned as the second relay result after
the refreshed token is evicted, so neither path loops. Tests live beside the
service in `service.test.ts`.


## GitHub access

The Make `userStand` RPC accepts `{ op: 'git', machineId, folder, operation }`.
The nested operation can be `sync_dev`, `push` or `merge_dev`. For publication
outside `stand/*`, pass the current branch as `name`. Only `merge_dev` accepts
`projectRef`. The `git` result reports conflicts in `files`, refusal codes in
`output`, and the local `gate`, `prNumber` and `mergeSha` as available.
See [User stands](server-internals.md#user-stands-make-stands-library).

`packages/shared/src/github.ts` defines GitHub metadata, write-only token input,
repository/defaults/Pages results, errors and the additive `GithubMakeCore`
port. Authenticated, no-store REST endpoints are GET/PUT/DELETE
`/api/me/github-access`, POST `/api/me/github-access/verify`, and GET/PUT
`/api/me/make-project-defaults`. Defaults are public, sislexa, html, Pages off.
In `sislexa` mode (no user token) GET access reports `login` = the App
organization with `permissionsOk: true` when the App is configured, and verify
(optional body `{ token?, mode? }`) obtains an installation token, reusing the
in-memory cache when valid, instead of checking a user token.
Pages status: workflow-built Pages (`build_type: workflow`) have no legacy build
record, so status comes from the latest `pages.yml` workflow run (`enabled`
without runs, `building`, `built`, `errored`). Publishing an already enabled
workflow-built site (`POST .../pages`, Make «Publish now») dispatches `pages.yml` on the
default branch and returns `building`; re-saving the Pages source would not deploy.
Repository installation tokens therefore include `actions: write`, and the
«Sislexa Projects» App has Actions read/write (granted 2026-12-06).

The schema-validated Make bridge dispatches `githubCreateRepository`,
`githubCredentialFor`, `githubPagesEnable`, `githubPagesStatus`,
`makeProjectDefaults`, and `githubGitRun`. The first argument is the
authenticated Make service's user. For Make, projectRef is the owned Make
conversation ID; legacy owned Core project IDs are also accepted. Credential responses are internal-only, no-store, and carry a
60-second delivery lease. This lease also does not evict an App installation
token from the service cache: consecutive authorized git commands for the same
repository can receive the same cached credential while it remains outside the
five-minute refresh margin. It does not change a PAT's GitHub expiration either;
a user PAT cannot be exchanged for a shorter-lived PAT. Consumers must send
the credential to the agent immediately and never persist or expose it.

`makeRepositoryConversation` accepts `[userId, idempotencyKey, name]` and returns
`{conversationId}`. The key is a 64-character hexadecimal Make operation hash.
Allocation is transactional, user-scoped and replayable, without creating a Core
project or adding a message. The additive method is validated locally while
Make's contract archive remains pinned; missing support returns 409
`github_unavailable`. The key must use lowercase hexadecimal; the name is
validated by the local dispatcher (1–100 ASCII letters, digits, underscore,
dot or hyphen, starting with a letter, digit or underscore). Invalid input returns
400 `invalid_github_request`. See [storage and quotas](data-auth.md#github-access).

The 409 above means an optional method is absent. If LocalMakeCore has the
method but no injected GithubService, it returns 503 `github_unavailable`.
`githubGitRun` requires machine write access; `cwd_forbidden` and `timeout`
remain distinct 409 errors, alongside `agent_git_missing`, `push_rejected`
and `agent_offline`. Core obtains credentials internally and masks Git output;
Make does not need to deliver a `githubCredentialFor` response to run Git.
The allocator validates the operation key's shape, but does not calculate the
hash or validate a Make operation payload against it. Persisting and reusing the
same operation key is the caller's responsibility. The RPC only returns a
conversation ID, not an operation status or a machine/stand binding.

`git.run` is an additive Agent wire request with requestId, cwd, args,
credential {host, username, password}, and timeoutMs. The response is
`git.run.result {requestId, result: {exitCode, stdout, stderr}}` or
`git.run.error {requestId, code, message}`. The released agent (0.28.0, agent-contracts 1.7.0)
answers with its owner envelope `git.result {requestId, exitCode, stdout, stderr, error?}`, where
`error` is `agent_git_missing`, `cwd_forbidden` or `timeout`; the registry accepts it, masks the
output and rejects with the error code. The `git.run.*` envelope stays accepted for compatibility.


## Make stand window RPC

Core's Make dispatcher accepts `standWindowStatus` and `closeStandWindow`
with `[userId, conversationId, window]`, validating the window against
`makeStandWindowSchema`. Missing implementations return 503
`stand_window_unavailable`; malformed arguments return 400.
Both operations require owned Make and Playwright Reader conversations.
Close additionally verifies the current binding and the previous Reader before
restoring it. The authorized Reader model target may carry `window: { url }`;
see [window recovery](features/make-browser.md#stand-window-recovery).

The local status fallback is `{ ready: false }` if no status callback is wired;
this differs from the dispatcher's 503 for a missing method. Status checks owned
conversation kinds but does not check the current Make binding. Close checks
that binding and returns 409 `stand_window_binding_changed` on mismatch; an
invalid owner/kind (including a previous Reader) returns 404
`conversation_not_found`. A valid previous kind is `web-reader` or
`playwright-reader`. Close restores the binding before stopping the runner.
Open fails with 503 `browser_window_not_ready` unless start returns ready,
and does not write the new binding in that case.

## Browser window preparation

`POST /api/browser/:id/start {window}` may return HTTP 202 with `BrowserWindowPreparing`: `status`, `machineId`, `machineName`, `phase`, and `percent`. `REST.browserWindowStatus(machineId)` encodes the machine id for authenticated GET `/api/browser/window-status`; foreign machines return 404 and owned machines without preparation return `idle`. `BrowserWindowStatusFrame` is server-to-client only and is registered in `ServerMessage` and `SERVER_MESSAGE_TYPES`. These credential-free types live in `packages/shared/src/browserWindow.ts`. See [state transitions and fallback](features/make-browser.md#headed-windows-on-the-users-machine).

Runner discovery uses a private agent-read descriptor and installation marker.
Its version/path validation adds no fields or credentials to the public preparation
REST/WS contract. A rejected dev descriptor follows the same preparation path.
See [discovery validation](architecture.md#user-machine-browser-windows).

## Speech runner API

Shared exports `SPEECH_RUNNER_API_PREFIX = '/api/speech-runner/v1/'`,
`SpeechProxyKind`, `SpeechProxyCapabilities` and `SPEECH_PROXY_LIMITS`.
The `stt/*` and `tts/*` routes preserve runner HTTP bodies; STT also relays
WebSocket frames. Model health advertises only healthy, tariff-allowed kinds in
`capabilities.speechProxy`. Models/full Bearer authority, service-token
replacement, limits and failure codes are described in
[speech API](stt-tts.md#speech-api-proxy). Runner wire schemas remain Voice-owned.

Origins listed only in `VC_SPEECH_CORS_ORIGINS` have CORS access to
`/api/speech-runner/v1/` without credentials. Browser STT clients can send
`sislexa-stt` and `sislexa-bearer.<token>` as WebSocket subprotocols.

The speech proxy permits only HTTP GET health/model/voice lists, TTS run
creation, status, audio and cancellation, and WebSocket STT transcription.
Methods and paths are matched against the Voice contracts. Other combinations,
including voice/model deletion and downloads, return HTTP 403 with
`{error: "speech_proxy_forbidden"}` without reaching the runner.
The provider's configured runner address may use HTTP or HTTPS, including
private-network HTTP; this does not expand the public operation allowlist.

## Model runner API

Core supplies the runner's `webMcpUrl`. A Model API consumer sends
`webConversationId` to request a provider-owned grant. The provider sends
`{t:"webCost",usd:number}` before the answer finishes. The consumer adds
finite positive amounts to the answer cost. See [Web tools](llm.md#web-tools-in-chat-turns).

GET `health` includes `capabilities.inputImages` for providers whose selected
executor advertises that provider kind. Without transit, POST `run` accepts
up to four JPEG attachments for a supporting executor. Core checks the base64
alphabet, JPEG prefix and 175,000-character limit per item, assigns its own
`input-N.jpg` names and keeps execution disabled. Invalid payloads return
400 `invalid_images`. Missing executor support returns 400 `input_images_unsupported`.
The [conversation file tools](llm.md#storage-backed-chat-attachments) use the
existing application transit when available.

POST `run` accepts optional `systemPrompt`: a string of at most 100,000
UTF-16 code units, rejected with HTTP 400 when malformed or oversized.
GET `health` advertises `capabilities.systemPrompt: true`. Consumers negotiate
this capability and retain a combined prompt with older endpoints. This adds no
tool or filesystem authority and does not change the NDJSON frame shapes.

POST `run` accepts `systemPromptMode: "replace"` only with explicit `textOnly: true`
and a nonblank `systemPrompt`. Unknown modes, missing prerequisites and combinations
with `transit` or `webConversationId` return HTTP 400 before dispatch. GET `health`
relays Claude's `capabilities.systemPromptReplace`. Core omits the mode for Codex
and when the destination does not advertise support.

A busy Codex thread is conveyed with `{t:"err",s:"model_api_thread_busy"}` before
the exit frame. Chat `TurnMeta` additionally has optional `stopped` and
`costPending` flags. A model API Stop can persist an empty assistant message for
these flags; cold-start history excludes empty messages.

Shared exports `MODEL_RUNNER_API_PREFIX = '/api/model-runner/v1/'`.
Core publishes POST `run`, DELETE `run/:id`, GET `run/:id`, GET `health` and GET `models`.
The opt-in raw routes accept ANY method at `provider/anthropic/*` and
`provider/openai/*`. Anthropic also accepts `x-api-key` when Authorization is
absent; verification still uses Identity token metadata. The provider path/query
and body are forwarded to the runner, while its service credential replaces caller
authentication. Disabled proxy or absent runner `capabilities.providerProxy`
returns 503 `provider_proxy_unavailable`. See [provider configuration](llm.md#api-моделей).
The run response preserves runner NDJSON frames and `x-run-id`; filesystem,
lifecycle, preview grants and MCP inventory are not public routes.
Bearer `models` tokens can also access the opt-in speech API below, but cannot
access unrelated Core APIs; `full` tokens can
use this subset with their user's active tenant. See [the complete transport
and accounting boundary](llm.md#api-моделей).

The existing personal usage response adds `tokens`, grouped by `sid` and
`tenantId`, with `actualMicroUsd` and `requests` from completed model API
settlements. A conversation filter returns an empty token breakdown.
The usage endpoint itself requires ordinary/full authority.

## Admin storage quota contract

`PATCH /api/admin/users/:name` accepts a separate `{ storageQuotaBytes }`
update: a non-negative safe integer or `null` to restore the deployment default.
The admin guard applies to reads and writes. Invalid or mixed role/LLM-limit
updates return 400; missing users return 404; an Identity without
`setUserStorageQuota` returns 503. The handler calls that Identity setter.
`AdminUserInfo` exposes the nullable override and optional `storageUsage`
(owner bytes, file count and effective quota). Shared IPC registers
`admin:setUserStorageQuota` with `{ name, storageQuotaBytes }` and an
`AdminUserInfo` result. See [quota ownership](data-auth.md#file-storage-metadata-and-quotas).

In Identity mode (sso-auth-v1 A4) Storage owns quotas: `GET /api/admin/storage`
(shared route `adminStorage`) returns `AdminStorageInfo` with `storageAdminUrl`
and the caller's `storageUsage`; `AdminUserInfo.storageAdminUrl` links user rows
to Storage administration, and the quota `PATCH` above returns 409.

## Agent installer downloads

Public GET requests under `/api/agents/` serve `install-android.sh`,
`install-linux.sh`, `install-macos.sh`, `install-windows.ps1` and
`install-windows.cmd`. If the installer check, module import or script
generation fails, Core returns HTTP 503 with `Cache-Control: no-store` and
`{"error":"Agent installer unavailable"}`. Internal paths stay in the server
log. A failed download does not take down `GET /api/health`.

## Local stand conversations

Development Core with an internal token registers `GET /internal/stand/conversations`.
The request must arrive over loopback with the stand's bearer credential.
An optional `query` filters IDs and titles across scopes, including Make.
The list returns up to 50 conversations ordered by update time. With `id`,
the response contains the ID and up to 30 recent messages with only `id`,
`role`, `text` and `time`. Unauthorized requests return 403 and missing
conversations return 404. See [machine stand access](data-auth.md#machine-stand-access).

## Machine storage migration

Core registers two authenticated POST routes in `routes/agents.ts`.

- `/api/agents/:id/storage/migrate` accepts the machine owner or an admin.
  The response contains `status`. HTTP 200 means `migrated` or `unchanged`,
  202 means `offline`, and 409 means `busy` or `conflict`. Missing ownership
  or authorization returns 403.
- `/api/agents/projects/:projectId/storage/migrate` accepts a project owner or
  an admin. It returns `results` with `agentId` and `status` for each linked
  machine. A non-admin gets `forbidden` for machines owned by other users.
  An individual exception yields `failed` and processing continues.

See [machine storage](machines.md#default-machine-storage-and-migration) for recovery.

## Core file storage and chat settings

The persisted assistant message and the message in `claude.done` carry generated
files in `attachments`. Each generated attachment has `origin: 'generated'`,
name, MIME type, size and a Storage reference. Fetch bytes using the reference's
space ID and path. The model receives a conversation-scoped path for subsequent
reads. Storage entries can carry `labels`. A user file PUT to a `conversation:` space passes `attached` through ChatLayout. Agent output keeps `generated`. Core sends `attached` or `generated`
in the remote file PUT query parameter `labels` when writing via ChatLayout.

New chat uploads return `UploadInfo.storage` with the virtual space ID
`conversation:<encoded conversationId>` and path `attachments/<filename>`.
Generated outputs use `artifacts/<filename>`. The conversation panel returns
physical entries under `chats/<conversationId>/` or
`projects/<projectId>/chats/<conversationId>/`. Use the returned prefix for
navigation. Changing the title does not change either address.
Tool spaces retain kind `chat` with stable refs `tool:chat`, `tool:make`,
`tool:console` or another writing application's ID. The list exposes these
spaces with localized titles. Nonempty conversation views appear under the owner’s chat or Make space in `folders` with `parentSpaceId`, physical `folder` and a stable `conversation:` ID. They are excluded from top-level totals. POST `/api/storage/spaces/:id/folder` accepts `{action: "rename" | "move" | "delete", path, value, count}` for owned folders. An empty path denotes a linked conversation. The value is a display name or an owned destination ID. Success returns 204. Linked folders retain their virtual ID and follow their new parent in subsequent writes. Transfers verify size and SHA-256 before switching the mapping and deleting sources. Deletion moves entries to the physical root trash. For Storage-backed conversations,
`GET /api/conversations/:id/storage` returns `ConversationFileStorageView`:
`{backend:"storage", conversationId, spaceId, prefix, space, entries}`.
Entries are restricted to that conversation's prefix. If files remain in legacy
spaces, optional `legacySpaces` contains their separate space and entry lists,
using the original ACLs. This includes old conversation spaces with shares: Storage
has space ACLs but no folder ACLs, so migration retains those spaces, records their
share IDs in the migration report, and never widens the grant to the shared tool
space. An empty conversation returns null until first use.
The machine-backed
response remains `ChatStorageView | null`.

Legacy application calls to create a `chat` space with a conversation ID receive
an opaque conversation-scoped space ID. Use it unchanged in Storage routes;
listing and writes resolve inside its mapped folder. Creating a share for such
an ID is rejected, since Storage supports space ACLs only. Files generated
through these calls and attachments share the layout functions. Saved URLs from
before migration or rename remain readable through Core, including thumbnails.
DELETE file accepts an optional numeric `If-Match` revision; stale revisions
return 409. Migration startup/report configuration and retained legacy shares
are documented in [Core storage](server-internals.md#core-file-storage).

Make owner MCP requests may send `x-sislexa-mcp-token` with the corresponding
service bearer. This is a Storage admission path, not a replacement for browser
cookies or user API tokens; no Storage request/response schema changes.
See [credential and scope checks](data-auth.md#shared-service-rpc-and-mcp-deployment-profiles-b17).

`POST REST.uploads` accepts legacy JSON/base64, raw bytes and a streamed
`multipart/form-data` body containing exactly one file and no text fields.
For raw/multipart, metadata uses `name`, `conversationId`, `agentId` and
`mimeType` query keys or same-name case-insensitive headers; query values win.
Raw uploads require a nonblank name; multipart defaults to the file's filename.
An explicit `mimeType` overrides the raw Content-Type or multipart file MIME.
`application/json` without a query/header name selects legacy JSON; supply the
name outside the body to upload a raw JSON file. Legacy JSON without a name
still defaults to `file`. All forms retain the decoded 32 MiB limit and return
the unchanged `UploadInfo`; the legacy JSON envelope is limited to 64 MiB.
Cookie mutations still require CSRF, and CORS permits the four metadata headers.
Bearer authentication, conversation ownership/tenant validation and upload rate
limits are shared by all three forms; the storage backend additionally requires
`conversationId`. The contract lives in `packages/shared/src/fileStorage.ts`; see
[Core parsing and streaming](server-internals.md#core-file-storage).
GET `STORAGE_REST.file(spaceId)` returns `ETag: "<spaceId>:<revision>"`,
`Last-Modified`, `Cache-Control: private, no-cache` and `Accept-Ranges: bytes`.
Matching `If-None-Match` (including weak/list validators) or, when no ETag
condition is present, `If-Modified-Since`, returns 304 before Core contacts the
storage node. A single byte range returns 206 with `Content-Range`; suffix and
open-ended ranges are supported, while malformed, multiple or unsatisfiable
ranges return 416 (`Content-Range: bytes */<size>` for known unsatisfiable size).
Stored chat attachment references use this same file route and semantics.
Full responses strictly above 1 KiB negotiate Brotli or gzip through
`Accept-Encoding` for text, JSON, JavaScript, SVG, XML and Wasm. They always
send `Vary: Accept-Encoding`; media, archives and byte ranges stay identity.
Raw file and upload-part PUTs may use `Content-Encoding: gzip|br`; Core applies
the configured file limit to decompressed file bytes; part bodies retain a 64 MiB limit.

POST `STORAGE_REST.batch(spaceId)` accepts `application/x-ndjson` (64 MiB
encoded request maximum). The first line is `{"operations":[...]}`, with 1..500
ordered operations `{op,path,to?,ifMatch?,createOnly?,bodyRef?}`; subsequent lines
are `{bodyRef,base64,mimeType}` payload records. References must be unique and
base64 canonical. Operations are read/write/delete/move/copy; writes reference
a payload record. Missing payloads, paths and revision conflicts are reported
per operation. Malformed envelopes/payload records reject the request before
mutation. Each operation commits independently; there is no batch rollback.

The response is streamed `multipart/mixed`. Each operation has an
`application/json` part with `Content-ID: result-N` (zero-based), carrying
`{status,entry?,error?,content?,bodyRef?}`. Small text reads (at most 256 KiB)
use `content:{encoding:"base64",data,contentEncoding?}`; other reads have
`bodyRef:"read-N"` and a following typed part with that Content-ID,
Content-Length and optional Content-Encoding. Compression follows the same
MIME, size and `Accept-Encoding` policy as ordinary file reads.
Clients must parse multipart boundaries, not split arbitrary binary on lines.
A disconnected response can leave completed mutations committed.
GET files with `?withContent=small` adds the same content object to eligible
entries; ordinary listing is unchanged. Text MIME types include text/*,
JSON, JavaScript, XML and +json/+xml suffixes.
Copy replaces the destination unless createOnly is set; its ifMatch checks the
destination revision. Move refuses occupied destinations and checks the source
revision; delete also checks the source. Write keeps existing revision semantics.

Resumable uploads use POST `STORAGE_REST.uploads(spaceId)` with
`{path,size,mimeType,ifMatch?,createOnly?}`, returning
`{uploadId,partSize,expiresAt}`. PUT `uploads/:uploadId/parts/:n` accepts
raw bytes, with zero-based part numbers and an exact final-part length.
GET `uploads/:uploadId` adds sorted `receivedParts` for resume;
POST `uploads/:uploadId/complete` publishes a StorageEntry, and DELETE
aborts. Missing parts or stale revision conditions return 409.
Sessions expire after 24 hours, allow up to 10,000 parts and survive Core/node
restart. The default part size is 8 MiB; the legacy single PUT remains capped
at 64 MiB. Each operation checks the current space write grant and the
session's authenticated creator. Concurrent part PUTs and part retries are supported.


Duplicate cleanup uses `POST /api/storage/spaces/:id/merge-duplicates`:
send `{}` to preview, then `{"previewToken":"<returned token>"}` to apply.
`{"dryRun":true,"previewToken":"…"}` previews explicitly; `dryRun:false`
without a matching token returns 409. A changed snapshot also returns 409.
Conflicting older versions are archived, not rejected: preview items include
optional `toPath` under `.duplicates/<spaceId>/`. See the deterministic ordering
and archive collision rules in [Core storage](server-internals.md#core-file-storage).
Space lists retain duplicates with the canonical owner/kind/ref space first.

Image previews use `GET STORAGE_REST.thumbnail(spaceId)?path=&size=128|256|512`.
PNG, JPEG, WebP and the first GIF frame are resized without enlargement and
returned as WebP (JPEG fallback). The response has a revision-and-size ETag and
supports 304; unsupported media returns 415. Storage-backed chat image metadata
sets `thumbnailAvailable` on both the storage reference and upload response.

`STORAGE_REST` из `shared/fileStorage.ts` реализован в `fileStorage/routes.ts`;
маршруты требуют сессию, cluster доступен только администраторам. Сервис
включается через `VC_FILE_STORAGE_MODE=embedded`. `chatFilesBackend` в настройках
принимает только `machine | storage`; неверное значение REST отклоняет с 400.
При включённом storage-backend загрузка в чат требует `conversationId` и
возвращает `UploadInfo.storage`. `REST.serverFile` распознаёт синтетический путь
`storage:<spaceId>/<path>` и читает файл с правами текущего пользователя.
Подробности: [server-internals](server-internals.md).

Shared Make may call `/api/storage/*` with its service bearer and a Core-issued
Make user delegation. Core checks the live user, tenant and storage ACLs; the
service bearer alone does not grant user access. For shared-service callers,
`POST /internal/whoami` resolves identity from the authenticated outer delegation,
not from headers supplied in the forwarded request body. Core's browser Make
proxy issues that delegation after session authentication and replaces incoming
authorization, cookies and delegation headers. See
[Make authorization](data-auth.md#make-service-storage-authorization).

Storage space title sync uses `PATCH STORAGE_REST.space(id)` with
`UpdateStorageSpaceRequest {title}`. Only the owner can rename; the trimmed
title must contain 1..200 characters. The response is `StorageSpace`.
Readers, writers and unrelated users receive 403.

Owner-only `POST STORAGE_REST.mergeDuplicates(id)` merges the matching
`(ownerId, kind, ref)` group for chat/make-project spaces. The contract and
archive behavior are defined once above; a changed snapshot returns 409 without
mutation, while same-path older versions are preserved at their reported
`toPath`. Personal spaces and malformed requests return 400. See
[duplicate cleanup](data-auth.md#idempotent-chat-and-make-spaces-sisl-808).

## Operator handoff

Core proxies `/api/kanban/handoff/*` to Kanban. The Kanban owner implements
signed export/import, journals, task continuation and the transfer coordinator.
`POST /api/agents/:id/switch-operator` requires an administrator who owns the
machine and accepts serverUrl, a target-issued machine token and timeoutMs.
It sends `agent.switchOperator`; AgentRegistry correlates the result by both
request ID and agent ID, returning switched/failed. Missing support times out
without claiming a successful switch. The response and audit log omit tokens.
The caller obtains the target token from the existing target-machine token
rotation route; handoff does not provision target projects or grant access.
Runtime installation and production deployment are not part of this protocol.
The route accepts WS(S) URLs without embedded credentials, query or fragment;
tokens must be nonempty strings of at most 4096 characters. The integer timeout
is 1000–120000 ms, default 30000 ms. Registry waiting adds a five-second result
delivery allowance. The regression test ignores a reply from a different agent
before accepting the selected agent's reply.

## Application frontend gateway

`GET /applications/:id/manifest.json` uses a configured source only when the
frontend or its catalog owner is enabled and local, and the source policy allows
it. With `NODE_ENV=production`, pinned owner archives take priority unless
`VC_APPLICATION_FRONTENDS_OVERRIDE=1`; development and frontends without a
pinned owner package retain configured sources. The same selection applies to
assets. A broken pinned installation returns 503 rather than falling back to an
override. Frontend IDs such as `make-ui` are distinct from deployment IDs such
as `make`; registration validates every source ID before filtering. Without a
selected source, the existing installed-artifact fallback applies. The manifest response keeps
`Cache-Control: no-store`; asset paths, manifest identity and source URL checks
remain in `routes/applicationFrontends.ts`. See
[product panel artifacts](ui.md#независимые-артефакты-продуктовых-панелей).

## Android download contract

`REST.androidApp` and `REST.androidApk` name public GET endpoints
`/api/app/android` and `/api/app/android/apk`. The manifest substitutes the Core
APK URL for the upstream location. The binary handler verifies pinned size and
SHA-256 before responding, including before a 304; unavailable pins return 404,
invalid/unavailable artifacts return 503. See [client distribution](clients.md#android-apk-distribution).
Agent registration accepts the additive `supervisor: 'android'` value without
replacing the owner's remaining wire contract.

## Thread cost client contract

`packages/shared/src/threadCost.ts`, now re-exported by the Shared package barrel,
is the source of truth for cost payloads, reset types and `ThreadResetMode`.
`THREAD_COST_REST.cost(id)` and `.reset(id)` build the GET `thread-cost` and POST
`thread-reset` paths under `/api/conversations/`, encoding the identifier with
`encodeURIComponent` (including embedded slashes). Existing `REST` helpers
remain available. The added `ConversationThreadResetResult` requires a
`ConversationSummary`; the existing `ConversationThreadResetResponse` permits
a null/absent summary and remains relevant when `summarize: false` skips refresh.
Do not infer a runtime non-null guarantee from the new result type.

The baseline contains only input tokens (including cache reads) and duration;
clients cannot display measured baseline cache/output values. It averages the
first up to three measured turns, not necessarily just the first turn. `extra`
contains signed differences and percentages against that baseline. The reset
recommendation uses absolute last-turn input plus cache, not the extra tokens
or elapsed-time percentage. Default thresholds are 300,000 (`consider`) and
1,000,000 (`reset`); use the returned thresholds. Calculation, estimation and
session filtering are described in [session cost and reset](llm.md#session-cost-and-summary-reset).

`threadReset` belongs to conversation settings alongside `loadServiceData`;
its default is `hint`. `chatContract.ts` explicitly rejects
non-string values and strings other than `off`, `hint`, `auto`. Save through
PATCH `/api/conversations/:id/settings` with `version: 1`, `expectedRevision`,
`owner: 'conversation'` and `values: { threadReset }`. A stale revision returns
409 `settings_revision_conflict` with the current snapshot; this differs from
409 `turn_active` on thread reset. Route implementation is
`apps/server/src/routes/chatSettings.ts`. Only `auto` triggers Core's pre-turn
summary reset when the recommendation is `reset` (`apps/server/src/turns.ts`).

Consumer integration requires refreshing cost on conversation open and after
`claude.done`, and hiding the indicator when an older Core returns route 404;
no additional WS frame is needed. These are client requirements, not proof of
a particular Core UI build's behavior. See [Core UI verification boundary](clients.md#chat-ui-and-timeline-thread-cost).
Shared regressions in `threadCost.test.ts` cover encoded identifiers, accepted
and rejected setting values, default mode, thresholds, signed deltas and missing
data. Core HTTP/reset regressions live in `apps/server/src/conversationThread.test.ts`.

## Voice module configuration

`GET /api/system/capabilities` includes optional `configured` on both `stt`
and `tts` statuses. Core sets it from the installed engine/client or complete
runner URL and credential configuration, independently of health, model files,
memory limits and the user's tariff. A connected service that is offline or
denied by the tariff remains configured; `available` and `reason` describe its
current usability. Older servers omit this additive field.

`CapabilityStatus`, public `stt.error` / `tts.error`, and the corresponding IPC
error payloads add optional `code` and `retryable`. Runner outages use
`runner_unavailable`, `retryable: true`, and the messages `Распознавание речи пока
недоступно` / `Озвучка пока недоступна`. Capability model and tariff failures use
`model_unavailable` and `tariff_denied` with `retryable: false`. Health refresh
restores availability without restarting Core; see [speech availability](stt-tts.md#доступность-функций).

The browser can suppress voice onboarding when both modules are unconfigured
without treating a temporary service outage as module removal. The endpoint
does not expose runner addresses or credentials. Server HTTP regressions live
in `apps/server/src/system/voiceConfiguration.test.ts`.

## Analytics module configuration

`SystemCapabilities.analytics?: { configured: boolean }` is an additive
deployment signal on `GET /api/system/capabilities`. Core sets it from the
managed Analytics dependency, without probing service health or exposing
addresses, credentials or the user's report permissions. Explicit false means
no module was configured; true includes an offline configured service. Clients
preserve legacy behavior when older servers omit the field. HTTP regressions
use actual component configuration in
`apps/server/src/system/analyticsConfiguration.test.ts`.

## Operator assistant project contract

`ProjectDetail` and the `projects:update` patch also expose optional
`operatorAssistantModel: OperatorAssistantModel`. The shared contract exports
`OperatorAssistantExecution`, `DEFAULT_OPERATOR_ASSISTANT_MODEL` and
`normalizeOperatorAssistantModel`; see [model normalization](projects.md#operator-assistant-model).
A `toolOnly` request restricts local shell and file access. The runner permits
the supplied MCP tools and, when `nativeWebSearch` is set, native search.
See [Model runner API](#model-runner-api).

`projects.ts` exports `OperatorAssistantMode` (`off | answers | full`) and
`OPERATOR_ASSISTANT_MODES`. `ProjectDetail` and the `projects:update` patch in
`ipc.ts` expose optional `operatorAssistant` and
`operatorAssistantLimits: Partial<OperatorAssistantLimits>`. An absent mode
means `off`; `normalizeOperatorAssistant` also maps unknown input to `off`.

`OperatorActionKind` and `OPERATOR_ACTIONS_BY_MODE` define the action contract:
`off` allows none; `answers` allows `answer`, `comment`, `escalate`; `full` also
allows `retry_step`, `discard_and_retry`, `restart_development`, `move_ready`.
See [project limits](projects.md#operator-assistant-limits) for defaults and
normalization. Execution and persistence belong to the external Kanban service.

## External agent API tokens

`REST.sessionApiTokens` maps GET/POST `/api/session/api-tokens`;
`REST.sessionApiToken(sid)` maps DELETE `/api/session/api-tokens/:sid`
with an encoded session identifier. Identity owns these handlers. API callers
send `Authorization: Bearer <token>` without cookies or CSRF; `/ws` accepts
the URL-encoded token in its `token` query parameter. Read-only tokens reject
REST mutations with 403; revoked tokens return 401. Issuance, permissions,
revocation and owner route maps are documented in
[External agent access through API tokens](agent-api-access.md).

## Subproject board contracts (board-subproject-view-v1 B01)

Shared defines `ProjectSummary.parentProjectId: string | null` and
`subprojectCount: number`. The full `ProjectDetail` inherits both; `Project`
is an alias for that full contract. `projects:update` accepts optional
`parentProjectId`: omission leaves the relationship unchanged, null detaches it.

`REST.subprojects(id)` builds `GET /api/projects/:id/subprojects`, returning
`ProjectSubprojectSummary[]` with `id`, `name`, and the viewer's `role`.
The corresponding `projects:subprojects` IPC channel is in `IPC_CHANNELS`.
No new WebSocket message types are introduced.

`BoardRequestOptions.projects` selects the requested project itself and/or its
subprojects. `REST.board(id, { projects: ['a', 'b'] })` produces
`/api/projects/:id/board?projects=a,b`. IDs are individually URL-encoded.
`REST.projectBoard` and `REST.projectBoardStatuses` accept the same options
and retain their legacy boolean includeCompleted argument. Both IPC loading
phases (`board:get`, `board:getStatuses`) share these options; callers must
send the same selection for the skeleton and TaskStatus requests.
Omission preserves the default project; an explicit empty list is transmitted
as `projects=`, distinct from omission. includeCompleted can be combined with
the selection.

`Board.projects` lists included projects as `{ id, name }[]`, including those
without tasks. A subproject task retains its original `projectId` and
`columnId`; optional `displayColumnId` names its column on the requested board.
These are shared contracts and URL adapters; server authorization, persistence,
and consumer integration are owned by the subsequent implementation tasks.

## Release disk preflight (release-disk-preflight-v1 B01)

Shared exports `RELEASE_MIN_FREE_BYTES = 10 * 1024 ** 3` (10 GiB),
`ReleaseDiskCheck`, `ReleaseDiskPreflight`, `parseReleaseDiskPreflight` and
`releaseDiskCleanupPrompt` through the release contract and package barrel.
`REST.projectReleasePreflight(id)` builds the encoded path for
`GET /api/projects/:id/releases/preflight?agentId=<encoded build agent ID>`;
the caller appends the query parameter.

Each check carries `role: 'build' | 'production'`, `machineId: string | null`,
`machineName`, `freeBytes: number | null`, `minBytes`, `ok`, `measuredAt`
(Unix milliseconds), and optional `error`. An unmeasurable machine must carry
`freeBytes: null`, `ok: false` and a nonblank error. Measured checks succeed at
`freeBytes >= minBytes` and omit `error`. The strict parser throws `TypeError`
for unknown or missing fields, invalid types, blank names/IDs/errors, negative,
fractional or unsafe numeric quantities, empty check lists, and contradictory
check or aggregate success flags. Aggregate `ok` equals every check's `ok`.

The HTTP 409 `ReleaseDiskLowResponse` is
`{ code: 'release_disk_low', error: string, preflight: ReleaseDiskPreflight }`;
`RELEASE_DISK_LOW` exports the code. Existing `releases:createBranch` and
`releases:deploy` request arguments accept optional `ignoreDiskCheck?: boolean`.
The Russian cleanup prompt names the machine, reports free/minimum GiB and
exact bytes (or the measurement error), lists cleanup candidates and asks to
show their sizes. It prohibits deletion without explicit user confirmation in
that chat and prohibits touching personal files.

B01 supplies pure contracts, validation and prompt generation. Kanban C01 owns
measurement, HTTP enforcement and owner authorization for overrides; Core UI
C02 owns preflight display and opening the cleanup chat. Building the shared
archive and commissioning those integrations belong to the integrator.

## Dev stands (dev-lane-v1 B01)

`REST.devStandAccess` (`POST /api/dev-stand-access`) and protected lease HTTP/WS
requests accept a Core cookie session or a full-access API/session Bearer
credential. The response remains `{url, expiresAt}`; credentials are not added
to that URL. Read-only API tokens are rejected at admission, while project
membership and lease ownership checks remain mandatory. See
[stand proxy authentication](server-internals.md#dev-stand-access-proxy).

The agent-facing Core gateway CLI and health contract are versioned separately
as `DEV_GATEWAY_VERSION` in Shared. `scripts/dev-gateway.mjs --version` (run with
`node --import tsx`) reports that version. `GET /__gateway/health` returns
`DevGatewayHealth`: version, standId and each component's upstream reachability.
`readDevGatewayManifest` accepts optional opaque `gateway` metadata and ignores
future top-level fields with warnings, while retaining strict component entries.
See [deployment](deploy.md#dev-stand-gateway-and-core-component-c02) for the full CLI contract.

`packages/shared/src/devStand.ts` owns the schema-1 `DevStandManifest`,
`DevComponentId`, `DEV_COMPONENT_REGISTRY`, build ID helpers and REST payloads.
The registry uses canonical `owner/repository` names. Ports are local defaults,
not allocations: Core 8787, Core UI 5273, Make 8788, Kanban 8789,
Playwright Reader 8797 and Image Studio 8796. The allocator supplies actual ports.
Readiness is `/api/health`, except Core UI (`/`, HTML).

Gateway consumers match the longest route prefix, with path-segment boundaries
for prefixes without a trailing slash. Core UI `/` is the UI fallback; Core owns
`/api` and `/ws`; product prefixes take precedence. Kanban has no public prefix:
Core connects to it through `VC_KANBAN_URL`. Routing and process execution are
implemented by the subsequent gateway, Kanban and Agent tasks, not by Shared.

`isDevStandManifest(unknown)` is a type guard;
`validateDevStandManifest(unknown)` returns the validated input or throws
`invalid_dev_stand_manifest`. Neither fills defaults nor mutates input. All six
components and their full lowercase 40-character hex SHAs are mandatory.
Unknown fields, unknown components, missing own fields and invalid sources are
rejected. IDs use ASCII letters/digits plus dot, underscore and hyphen, up to
128 characters, starting with a letter/digit. Repository values use
`owner/repository` (forks are allowed by the schema; authorization is the owner's
responsibility). Optional URLs must be absolute HTTP(S), without credentials or
fragments. `startedAt` is a nonnegative safe integer in Unix milliseconds.
`devBuildId` is permitted only for `source: 'dev'` and must match the SHA prefix.

`formatDevBuildId(version, sha)` accepts a release `major.minor.patch` and a full
lowercase SHA; it emits `<version>-dev.<sha12>`. Prerelease/build metadata inputs
and leading-zero version parts are rejected. `parseDevBuildId` returns
`{ version, sha12 }` or `null`; `isDevBuildVersion` recognizes exactly this wire
format. Release consumers must reject these versions (enforcement is C02).

| Method and path | Request | Success response |
| --- | --- | --- |
| GET `/api/projects/:id/dev-stands` | No body | `ListDevStandsResponse` (manifest array), 200 |
| POST `/api/projects/:id/dev-stands` | `CreateDevStandRequest` (`machineId`, `baseEnvironmentId`) | `CreateDevStandResponse` (manifest), 201 |
| GET `/api/projects/:id/dev-stands/:standId` | No body | `GetDevStandResponse` (manifest), 200 |
| POST `…/:standId/components/:component` | `StartDevStandComponentRequest` (`repository` and exactly one of `sha`, `branch`) | `StartDevStandComponentResponse` (manifest), 200 |
| DELETE `…/:standId/components/:component` | No body | `ResetDevStandComponentResponse` (manifest), 200 |

`REST.projectDevStands`, `REST.projectDevStand` and
`REST.projectDevStandComponent` encode dynamic segments. Create/start request
type guards reject unknown fields. The owner resolves a branch to a full SHA
before calling the Agent; responses always contain resolved SHAs. Reset stops
the override and restores the base component entry. The owner publishes the new
manifest only after success; failed starts preserve the previous manifest.
Errors use `DevStandErrorResponse` (`error`: stable code, `message`: diagnostic).
`DEV_STAND_ERROR_STATUS` is the authoritative code-to-HTTP mapping, including
invalid input, access errors, missing stand/base/repository/ref, conflicts,
unavailable machines/ports, dependency/process failures and readiness timeout.

`packages/shared/src/devProcess.ts` defines the additive Agent RPC extension.
Requests use existing Agent envelopes (`t`, `requestId`), with payload fields at
the top level. `devProcess.start` carries `standId`, `component`, `repository`,
resolved `sha`, `command` (nonempty executable/argument array), `env` and allocated
`port`. Stop/status carry `standId` and `component`; logs additionally accepts
`limit` (default 200, range 1–1000). Start returns only after readiness, with
`state: 'ready'`, repository, SHA, URL and `startedAt`; stop returns after cleanup
with `state: 'stopped'`. Status describes the current lifecycle; logs returns
redacted timestamped stdout/stderr lines and a truncation flag.

Success envelopes use `t: '<method>.result'`, `requestId` and `result`; failures
use `t: 'devProcess.error'`, `requestId`, `method`, stable `code` and diagnostic
`message`. `DevProcessRpc` binds methods to request/result types, and the
`DEV_PROCESS_REQUEST_TYPES` / `DEV_PROCESS_RESPONSE_TYPES` registries derive from
the same exhaustive method map. Shared's `agentProtocol.ts` and barrel extend
`ServerToAgent` / `AgentToServer`; the published Agent owner package remains
unchanged until the integrator distributes this contract. These are Agent wire
messages, not browser `ClientMessage` / `ServerMessage` events.

## Knowledge modules and service RPC (B01)

`@voicechat/shared` 0.1.11 adds `KbModule` and `REST.kbModules`
(`GET /api/kb/modules`, result `KbModule[]`). Each module has a lowercase
hyphen-separated slug `id`, `title`, nullable `repository`, `ref`, `path`,
nullable `indexedSha`, nullable `indexedAt` (Unix milliseconds), and `status`
(`ready`, `indexing`, `failed`, or `disabled`). Null index metadata means there
is no successful index yet; a failed refresh can retain the last successful metadata.

`KbDocumentSummary` (and therefore `KbDocument`) and `KbSearchResult` gain an
optional `module`. Context sections inherit it. `KbTopicsRequest`,
`KbSearchRequest`, and `KbContextRequest` accept an optional module slug;
absence means all modules visible to the authenticated viewer. This filter
does not grant access or replace scope/project authorization. Existing IPC
topics calls without arguments and context calls with only query/budget remain
valid. REST keeps the existing `q`, `kind`, `tags`, `limit`, `budget`, `scope`
and `projectId` parameters and adds `module` to topics/search/context.

File topic IDs use `<module>:<path>`. `parseKbFileDocumentId` resolves an
unprefixed legacy ID to `core`; `formatKbFileDocumentId` produces the qualified
form. Paths are preserved verbatim, including existing extensionless topic IDs:
`features/project-knowledge-base` and `core:features/project-knowledge-base`
identify the same topic. Do not add/remove `.md` or URI-decode in these helpers.
The helpers reject malformed slugs, empty paths, traversal segments, backslashes,
control characters and additional colons. Database article IDs remain opaque;
do not pass them through the file ID helpers. REST document IDs are URL-encoded
as a single path parameter using the existing `REST.kbDocument` helper.

`kbService.ts` exports the typed `KbServiceRpcMap`, argument/result lookup types,
and runtime `KB_SERVICE_RPC` validation registry. Stable service method names are:

| Method | Argument | Result |
| --- | --- | --- |
| `status` | void | `KbStatus` |
| `modules` | void | `KbModule[]` |
| `topics` | `KbTopicsRequest` or void | `KbDocumentSummary[]` |
| `document` | `{ id: string }` | `KbDocument` or null |
| `search` | `KbSearchRequest` | `KbSearchResult[]` |
| `context` | `KbContextRequest` | `KbContextBundle` |
| `write` | `KbDocumentDraft` | `KbDocument` |
| `delete` | `{ id: string }` | void |
| `usage` | `KbUsageRequest` | `KbUsageResult` |

Usage arguments select `target: conversation | project | run | task` with the
corresponding `conversationId`, `projectId`, `runId`, or `projectId` + `taskId`.
Results carry the same target and its existing report type. JSON transports omit
void arguments and encode the void delete result as null. Validators operate on
decoded values (`query`, numeric limit/budget, array kinds/tags); HTTP adapters
remain responsible for query-string conversion. Optional unknown fields are
tolerated for forward compatibility, and no new numeric limits are imposed on
legacy requests.

`createKbServiceRpcDispatcher` is the pure boundary adapter: it validates before
dispatch and passes the host's viewer context separately to every handler.
Handlers must enforce the existing access rules; payload fields cannot establish
identity. Invalid RPC input throws `TypeError`; handler errors propagate for the
host transport to map. The registry does not implement networking or storage.
B01 defines and tests this shared boundary; Core engine/REST adoption belongs to
C01, the engine-backed in-process adapter to U03, and remote transport deployment
to kb-service-v2.

## Paged conversation history

`@voicechat/shared` 0.1.11 adds optional `limit` (integer 1..200) and `before`
(exclusive message ID cursor) to `GET /api/conversations/:id` and the
`REST.conversation(id, query?)` URL helper. With `limit`, the response retains
`conversation` and `messages` and adds `history: { hasMore, oldestId, total }`.
The first page contains the latest published messages; subsequent pages use
`before=history.oldestId`. Each page is returned in chronological publication
order (`history_position`, then `id`). `hasMore` indicates older messages;
`oldestId` is null for an empty page. `total` counts all currently published
messages in the conversation, independent of the cursor, and can change between
requests. New replies appended between pages do not shift older pages.

Without `limit`, the response remains the complete legacy history with no
`history` field; `before` is ignored. Existing scope and project authorization
still applies, including `scope=make` and Kanban's required `projectId`.
Unknown, deleted, queued, or other-conversation cursors return HTTP 400 with
`code: 'invalid_history_cursor'`. Invalid paging parameters return HTTP 400 with
`code: 'invalid_history_query'`; inaccessible conversations still return 404.
Clients should restart pagination after an invalid cursor.

Both SQLite and Postgres use bounded keyset queries and the
`idx_messages_history_page` index on `(conversation_id, state, history_position,
id)`, fetching at most `limit + 1` message rows. Queued messages are excluded
from pages and totals. Legacy desktop imports with null history positions use
separate indexed ranges preserving the complete history's existing order.
The existing `loadServiceData` setting and
`stripServiceData` projection apply equally to paged and complete responses;
stored diagnostics and WebSocket message events are unchanged.
The renderer IPC channel `conversations:get` accepts the same optional `limit` and
`before`; web and desktop hosts map them to the REST query.

## Rolling conversation summaries

`Conversation.summary` is optional and contains `text`, the inclusive
`coversUntilMessageId` boundary, and `updatedAt` in Unix milliseconds. `GET
/api/conversations/:id/summary` returns that object or `null`; `POST
/api/conversations/:id/summary/refresh` runs an on-demand refresh and returns
the resulting object. A stored change is also delivered to the owner's active
connections as `chat.conversation` with the complete updated conversation.

## Versioned chat/application boundary

`packages/shared/src/chatContract.ts` is the additive public boundary for reusable
chat clients. It declares a freshly verified application context at
`GET /api/chat/context`; `/api/chat/settings` and
`/api/conversations/:conversationId/settings` are revisioned account
and conversation settings routes (GET, PATCH, and PUT). The contract lists the existing chat-owned
settings from the C01 parity inventory and separates local device preferences.
Device settings are echoed by a local adapter and Core never persists them.
The settings routes use existing authenticated user ownership. They do not enable
external application access. The application context and WebSocket handshake remain
contracts for subsequent implementation; `/api/settings` remains compatible.

Settings writes require `{ version: 1, expectedRevision, owner, values }`.
The account route accepts only `account`; the conversation route accepts only
`conversation`. Invalid types, unknown keys and device writes return 400;
inaccessible conversations return 404. Stale revisions return HTTP 409 with
`{ code: 'settings_revision_conflict', current }`. A successful write increments
the account-wide revision, including no-op patches. Clients must read the returned
snapshot before their next write; revisions are not per host or browser instance.

`SettingsRepo` lazily migrates legacy settings into a versioned record in the
existing settings table. Account defaults are persisted, conversation overrides
retain null inheritance, and legacy names (`skillNames`, `llmModel`,
`kbContextMode`) map to the S1 names (`skills`, provider-specific `model` /
`codexModel`, `kbMode`). Inactive provider model selections and context preset IDs
are retained in the canonical record. Selecting a context preset applies its
disabled-context list to the existing runtime; later manual list changes clear
the preset selection. Device values are omitted from migration and responses have
`device: {}`; local adapters supply local preferences.

Database transactions lock the revision record and affected legacy rows before
checking revisions and writing. Both SQLite and Postgres use the existing SQL
adapter. No process-local mutex or host identifier defines settings identity.
The canonical adapter writes through existing conversation domain methods, so
turn execution sees the same values; legacy API edits are reconciled on the next
settings read/write and invalidate stale revisions. A conflict never applies any
part of a patch. Restarting Core retains revisions and migrated values.
Deleting a conversation removes its canonical preferences in the same transaction;
account deletion removes the versioned settings record.

The context keeps SDK application attribution, principal, exact permissions,
resource grants and host capabilities separate. A capability only describes
whether a feature can currently be used and never grants a permission or resource.
Core constructs the context only from authenticated Identity/SDK output; request
bodies cannot provide or override it. `createVerifiedChatApplicationContext` is
the validating boundary adapter and `decideChatAccess` applies expiry,
permission, capability and conversation grants independently.

The new WebSocket handshake will start with `chat.connect` on every open,
including reconnect. Core will re-authenticate and answer with `chat.ready`, a new verified context, settings
snapshot and either a resumed cursor or `resync-required`. Expired cursors,
changed scopes and server restarts require authoritative REST snapshots; clients
must not reuse old context, subscriptions or infer missed state. Settings changes
are invalidations via `chat.settings.updated`; revision conflicts return the
current snapshot.

`LlmAccountingContext.application` is an optional versioned attribution snapshot
for executor requests and receipts. Core derives it from the verified delegation,
never from a client-supplied body. Existing runs without this field remain
unattributed. The runner accepts application snapshots only from its authenticated
Core service owner; Core compares returned receipt attribution before settlement.

Chat contract `1.3.0` adds three conversation settings. `fieldOfWork` accepts up to 80 characters and `learningGoal` up to 160. `expertise` accepts an empty string, `beginner`, `intermediate` or `expert`. The settings write envelope remains at version 1.

`CHAT_CONTRACT_ARTIFACT` is the canonical deeply frozen consumer manifest and
`CHAT_CONTRACT_ARTIFACT_SHA256` pins its canonical JSON. The Core contracts
release archive exports both through `@voicechat/shared`.

## Request correlation and operations endpoints

HTTP responses include `x-request-id`. Core accepts only bounded visible
identifier characters from a caller and otherwise generates a UUID. The validated
value crosses Core proxies and public Billing/Analytics calls, but is never an
authentication or idempotency key. Browser CORS allows the request header and
exposes the response header.

`REST.adminOperationsStatus` returns bounded HTTP counters and active alerts;
`REST.adminOperationsMetrics` returns the same process telemetry in Prometheus
text form. Both routes require a system administrator and disable caching.

## Development preview contracts

Shared `developmentPreview.ts` defines settings, lifecycle/result states, diagnostics, evidence and preview operations. Task CI GET/PUT exposes `developmentPreview` separately from `browserCheck.failurePolicy`. Unknown preview environment/DSN/volume fields are rejected with HTTP 400 before settings changes.

`GET /api/ci/runs/:runId/development-preview` returns the authorized run's state. POST accepts only `restart` or `stop`, checks the run initiator and requires an active run. The optional renderer CI bridge method uses these routes. Lifecycle JSON is persisted and broadcast through existing `ci.log` system events, and RunFeed renders its status, diagnostics, preview/screenshot links and actions.

The CI MCP broker publishes `preview_start`, `preview_status`, `preview_logs`, `preview_restart`, `preview_stop` only for a registered development preview. These tools accept no caller-provided paths, tokens or Compose configuration.

## Коды ошибок и текст для человека

Сервер отвечает короткими кодами (`forbidden`, `csrf`, `machine_offline`,
`feature_unavailable`) — это удобно клиентам и логам, но в тосте код ничего не
объясняет. Перевод живёт в `packages/shared/src/serverErrors.ts`
(`serverErrorMessage`) и применяется **один раз в транспорте**
(`createHttpApi`), а не на каждом экране. Неизвестный код возвращается как есть:
терять информацию хуже, чем показать технический текст. Тест
`serverErrors.test.ts` держит список кодов, реально отправляемых сервером, —
новый код без перевода он подсветит.


## Отдельная студия картинок

Выделение `apps/image-studio` сохраняет REST `/api/image-studio/*`, публичные `/g/*`,
мост `imgstudio:*` и WS чата. Внутренний контракт ядро ↔ студия —
`packages/shared/src/imageStudioInternal.ts`: RPC портов, отдельный запрос генерации с
отменой при обрыве HTTP и пересылка авторизации в общий `/internal/whoami`.
Внутренние запросы требуют `VC_INTERNAL_TOKEN`, а не пользовательский токен.
Ошибки недоступности `image_studio_unavailable`/`core_unavailable` переводятся в
`serverErrors.ts`; при перезапуске галерея сохраняется, активная генерация отменяется.

## Reader ports и неизменённые backend-контракты

Выделение Reader не меняет `/api/preview`, `preview.action`/`preview.result`, `voicechat.web-recorder.v1`, conversation schema или browser-runner protocol. Web Reader принимает relay через `PreviewRelayPort`, адресует результат `conversationId` + `requestId` и инвалидирует доставку при смене активного разговора/dispose. Playwright Reader работает через `BrowserSessionPort` и показывает только capabilities, которые вернул adapter.

Источники истины — читай их, а не пересказ:
`packages/shared/src/protocol.ts` (REST-пути + WS-сообщения),
`packages/shared/src/ipc.ts` (формы мостов `window.*`),
`packages/shared/src/agentProtocol.ts` (сервер↔машина).
Протокол сервер↔исполнитель LLM живёт отдельно — `packages/shared/src/llm.ts`,
описание в [features/llm-runners.md](features/llm-runners.md).

## Состав релиза

`GET /api/projects/:id/releases/:releaseId/changes?from=<sha>` возвращает `ReleaseChangesResult`: `toSha`, `fromSha` и `changes` (`ReleaseChange[]`). Без `from` сервер сравнивает с текущим production SHA; если production отсутствует, `fromSha` и `changes` равны `null`, что намеренно отличается от пустого diff. Параметр `from` всегда означает явное сравнение двух релизов. Web-мост — `releases:changes`, URL строится только через `REST.projectReleaseChanges`. SHA валидируются до удалённого выполнения, а результат пары `from`/`to` кэшируется на минуту на уровне `ReleaseManager`.

Список `GET /api/projects/:id/releases` по умолчанию не возвращает записи с `archived_at`; query `archived=1` включает их. Мост `releases:list` передаёт это как `includeArchived`, сохраняя прежнее поведение для клиентов без нового аргумента.

## Правило добавления чего угодно в контракт

1. `packages/shared` — тип/поле/путь. WS-сообщение добавляется **и** в union
   (`ClientMessage`/`ServerMessage`), **и** в список `CLIENT_MESSAGE_TYPES` /
   `SERVER_MESSAGE_TYPES` (иначе падает тест контракта `protocol.test.ts`).
2. Сервер — обработчик (`routes/*.ts` для REST, `session.ts` для WS).
3. Мост — `packages/ui/src/remote/index.ts` (web) и, если фича нужна в desktop,
   `apps/desktop/src/preload/index.ts` + `main/ipc/handlers.ts`.
4. Стор/компонент в `packages/ui`.

Новый REST-путь **всегда** добавляется в объект `REST` — клиенты не пишут строки
URL руками. Параметризованные пути — функции: `REST.conversation(id)`.

Completed message history and WS frames never include `activity` or `request`,
regardless of `loadServiceData`. `stripServiceData` retains byte counts in
`meta.serviceData` and lightweight fields such as `model` and `permissionMode`.
The setting defaults to false and gates the explicit on-click endpoint
`GET REST.messageServiceData(conversationId, messageId)`, returning
`{ activity, request }` for one published message. `TurnRequestInfo` stores
`messageCount` and `lastMessageId`; optional `messages` is deprecated for legacy
client compatibility. Details show the actual `prompt`, not a duplicate transcript.

Для форм сообщений и загрузок есть намеренное дублирование: REST-версия `AddMessageArgs` и `UploadInfo` описана в `packages/shared/src/protocol.ts`, а bridge-версия в `packages/shared/src/ipc.ts` добавляет `conversationId` к сообщению и задаёт `IpcInvokeMap`. Поэтому новое поле вложения или загрузки меняется синхронно в обоих файлах, затем прокидывается серверным route и `packages/ui/src/remote/httpApi.ts`; иначе web и desktop разойдутся по типам или телу запроса.

## REST

Protected `/api/*` routes use the global guard from
`@sislexa/identity/server/users/auth`, registered by Core's `server.ts`.
Identity OAuth mode accepts its verified bearer or application-session cookie.
`isPublic` excludes health, `/api/session/*` and public agent/desktop downloads
from that guard; session handlers must authenticate their own requests.
Admin routes additionally require `requireAdmin`.

In Identity OAuth mode, `GET REST.sessionMe` (`/api/session/me`) returns
`{ user, csrf, notices }` with `Cache-Control: no-store`. The user retains the
legacy shape: `name`, account-derived `role`, `account`, and
`mustChangePassword: true` only when required. Cookie sessions return the OAuth
CSRF token; bearer requests omit it. Missing/invalid sessions return 401;
blocked or missing accounts and denied tenant access return 403.
`POST REST.sessionNoticesSeen` authenticates and acknowledges security notices;
cookie requests require `x-csrf-token`. Core CORS permits that header alongside
the legacy `x-vc-csrf`, as checked by `routes/rest.auth.test.ts`.

OAuth mode explicitly rejects the legacy bootstrap helpers
`POST /api/session/preview`, `POST /api/session/cookie`,
`GET /api/session/signup` and `GET /api/session/account-access`: unauthenticated
requests return 401 and authenticated requests return 403. They do not return
route-not-found or issue legacy credentials. See the
[Core registration boundary](server-internals.md#identity-oauth-session-bootstrap).

`Conversation.contextUsage` — необязательный снимок заполнения текущего LLM-потока:
`{ usedTokens, windowTokens, provider, model, measuredAt }`. Для Claude `usedTokens`
равен input + cache read + cache creation последнего assistant turn; для Codex —
только `last_token_usage.input_tokens`, а не кумулятивный total потока. Размер окна
берётся из общей таблицы моделей с консервативным fallback 128k. Поле приходит и в
`GET REST.conversation(id)`. The legacy `POST /api/conversations/:id/thread/reset`
(`REST.conversationThreadResetLegacy`) clears the provider session and usage,
adds a system note and returns the updated `Conversation` without refreshing
its summary. The new `POST REST.conversationThreadReset(id)` (`/thread-reset`)
refreshes the summary by default (`summarize: false` skips refresh) and returns
`{ ok: true, summary }`. Both require ownership and reject active turns with
409 `turn_active`; foreign and missing conversations return 404.
`GET REST.conversationThreadCost(id)` (`/thread-cost`) returns scalar usage,
first-turn baseline, deltas and reset recommendation for the active session.
Conversation settings include `threadReset: off | hint | auto` (default `hint`).
See [session cost and reset](llm.md#session-cost-and-summary-reset).

### Studio item trust

`GET /api/studio/items/:id/trust` returns `StudioItemTrust` for the current
catalog version. Encode the entire item ID as one path segment. Both methods
accept optional `mode` and `environment` (`work` by default, or `lab`).
Missing and inaccessible items return 404. Optional exact filters are `task`,
`provider`, `model` and `coreVersion`. Each entry in `reports` contains its
`context`, personal assessment and nullable community assessment. A single
match also populates the top-level context and assessments. Multiple matches
return `select_context` instead of a pooled score. No match requests an
independent check. Use `recommended`, `reasons` and `nextAction` to explain
limitations and request reassessment. See Studio item trust in server-internals.

For mode capabilities, `PUT` on the same path accepts `{version, enabled}`
and returns the updated report. A stale version returns 409. This changes
only the caller's participation in aggregate statistics. See
[Studio evidence and thresholds](server-internals.md).

The `excluded` counters group repeats, related turns and synthetic runs.
Lab results remain measurable in personal reports without raising trust.

### Studio item quarantine

Admins can GET `/api/studio/items/:id/safety` for a visible shared mode,
mode instruction, skill, scenario or builtin text. Encode the full item ID.
The report includes the current version, blocked state, affected items,
scenarios and the incident history for the requested item.

POST to the same URL with the current `version` string and an `action`.

- `quarantine` optionally takes a failed attempt in `failure`.
- `verify` requires `evidence` for a newer version. Both attempt references
  use `{conversationId, turnId, attempt}`. Inspect the last protocol entry
  for `passed` and `dependenciesPassed`. A failed check keeps quarantine active.
- `approve` requires the latest successful verification for that version
  and an unchanged, valid dependency graph. The report records the replacement.

Hidden items and inaccessible attempts return 404. Stale versions and invalid
state transitions return 409 with `safety_conflict`. Running a blocked scenario
returns 409 with `studio_quarantined`.

### Studio Workspace

`POST /api/studio/workspace` accepts three actions.

- `{action:"open",source,input}` returns `{id,projectId}`. If the same user is opening
  or already holds a workspace, Core returns HTTP 409 with `{"error":"studio_workspace_busy"}`.
  Clients can retry this open without submitting a model request.
- `{action:"verify",id}` checks the tool order, card, file and final assistant reply.
  The reply must contain the entire normalized report. Earlier progress messages are allowed.
  HTTP 422 returns `{error:"studio_evidence",reason}`, where reason is one of
  `missing_report`, `call_order`, `card`, `file`, `missing_reply`, `reply_mismatch` or `scope_or_storage`.
- `{action:"close",id}` disposes of the project and returns `{closed:true}`.

### Tenant selection

An authenticated REST client selects one of its current Identity memberships
with `x-sislexa-tenant-id`. Omitting the header selects the personal tenant.
Identity rejects foreign or removed memberships before Core handles the request.
Browser WebSockets carry the same selection as the encoded `tenantId` query
parameter because the browser WebSocket API cannot set a custom header.

### Multi-project integration tokens

`POST /integrations/v1/projects/:id/tasks/:taskId/actions` requires `tasks:control`
and an allowed project. Token issuance accepts this scope alone or with
`tasks:read` and `tasks:external`; none of these scopes implies another.
The shared `BoardCardActionRequest` has `action` (`retry_stage`,
`restart_development`, `move`, `comment`, or `set_engine_result`), optional
`stage` (QA stage), `column` (column semantic type), `text`, and `result`.
The result contains `status` (`done` or `failed`), `branch`, `sha`, `summary`,
and `evidenceUrl`. `BoardCardActionResponse` is `{ ok, runId?, error? }`.
Core forwards the body to `POST /internal/kanban/projects/:id/tasks/:taskId/actions`
using internal Bearer authorization and preserves upstream status, body and
content type. Missing/invalid/revoked tokens return 401; scope/project failures
return 403, missing board URL/internal token returns 503, and transport failures
return 502. The external board validates actions and owns their execution.

`POST /api/projects/:id/integration-tokens` accepts the existing `name` and
`scopes` plus optional `projectIds` (1–50 unique ids). The list must contain
`:id`, and the authenticated caller must own every listed project. Responses
expose both `projectIds` and compatibility `projectId`, which is always the first
entry. When omitted, `projectIds` is `[projectId]`.

An integration principal returned by `/internal/whoami` has
`{kind: 'integration', projectId, projectIds, scopes}`. The compatibility
`projectId` remains the first entry. Integration ingress authorizes its URL
project by membership in `projectIds`; token listing and revocation remain
anchored to `projectId`.

`GET /integrations/v1/projects/:id/tasks/state` requires an integration token
with `tasks:read` and `:id` in its `projectIds`. Missing, invalid or revoked
credentials return 401; a missing scope or foreign project returns 403 before
contacting the board. Token creation accepts `tasks:read` alone or together with
`tasks:external`; read permission does not authorize external task upserts.
Core forwards the request to the external board's
`GET /internal/kanban/projects/:id/tasks/state` with its internal Bearer token,
preserving the response body, status and content type. Missing board configuration
or internal credential returns 503; transport failures return 502.

The response is `BoardCardsSnapshot` (`packages/shared/src/integrations.ts`):
`{ generatedAt, tasks: [{ id, seq, key, title, column: { id, name, semanticType },
autoPilot, autoPilotFixCycles, updatedAt, labels, development, qa, merge,
decisionReason }] }`. Timestamps are Unix milliseconds and labels are strings.
`development` is null or `{ runId, status, startedAt, finishedAt, failedStep }`,
with nullable start/finish times and a nullable failed step
`{ title, exitCode, tail }` (exitCode may be null). The board supplies `tail` as
the last at most 40 redacted lines joined into a string. `qa` contains
`{ stage, status, failedSummary }`; `merge` is null or
`{ runId, status, targetBranch, failedSummary }`. Failure summaries and
`decisionReason` are nullable strings. Snapshot assembly, status derivation,
log truncation and redaction belong to the external board; Core only authorizes
and forwards the request.

Core stores tenant ownership on projects and conversations. The public transfer
boundary is `PUT REST.projectTenant(id)` with `{ tenantId }`; only a project
owner who is also owner/admin of the destination tenant may use it. The project
and all attached conversations move atomically. A tenant mismatch returns 404.

**Список бесед пагинируется.** `GET /api/conversations` понимает `limit` (сайдбар
берёт последние 20 и добавляет по 20 при прокрутке), курсор `beforeAt` + `beforeId`
и окно `since` (осталось в контракте, клиент им сейчас не пользуется). Курсор — пара «время + id», иначе беседы с
одинаковым `updated_at` теряются между страницами. Без параметров отдаётся всё:
на этом держатся мосты и тесты.

**`GET /api/conversations/task-chats` не отдаёт сводки ранов** — только ключ, тип
и колонку. Сводка приезжает по `?withRuns=1`; она стоит пяти запросов на метку и
весила 91% ответа. Поле `run` в `TaskChatBadge` опционально.

Группы: сессия, разговоры и сообщения (+ поиск),
идемпотентный импорт legacy-данных desktop (`POST /api/migrations/desktop`), вложения (`/api/uploads`),
настройки, возможности системы, STT-модели, TTS-голоса и каталог, MCP-серверы,
статус входа CLI, машины (+ политика, токен, файловые операции, exec),
наблюдатели сессий Claude (`/api/cc/*`) и Codex (`/api/cx/*`), база знаний
(`/api/kb/*` + телеметрия обращений `/api/conversations/:id/kb-usage`,
`/api/projects/:id/kb-usage`, `/api/ci/runs/:runId/kb-usage`,
`/api/projects/:id/tasks/:taskId/kb-usage`), отчёт по расходу модели в CI-ране
(`/api/ci/runs/:runId/report`, `/api/projects/:id/tasks/:taskId/report`), админка
пользователей и реестр LLM-исполнителей (`/api/admin/llm-engines`,
`/api/admin/llm-engines/:id`, `/api/admin/llm-engines/:id/health`), помощник промптов (`POST /api/prompt/suggest` — одноразовый LLM-вызов,
переформулировки черновика; канал `prompt:suggest`). `GET REST.usage` (`/api/usage`) выдаёт отчёт расхода только владельцу Bearer-сессии: `unit`, `from`, `to`, `conversationId`; мост — `usage:report`. Полный список — константа `REST`.

Контекст разговора («что получит ИИ»): `GET /api/conversations/:id/context-snapshot`
(снимок сохранённого состояния), `POST /api/conversations/:id/context/:itemId`
(тумблер пункта; безопасность выключить нельзя — 400),
`POST /api/conversations/:id/context-kb-preview` (что подберёт база знаний для
черновика; **POST**, потому что черновик — текст пользователя и в URL ему не
место) и `GET /api/conversations/:id/agents-chain` (чтение цепочки AGENTS.md с
машины по явной просьбе). Мосты: `conversations:contextSnapshot`,
`conversations:setContextItem`, `conversations:contextKbPreview`,
`conversations:agentsChain`, `conversations:contextDiff`
(`GET …/context-diff/:otherId` — чем контекст отличается от другого разговора,
только чтение), `conversations:copyContext`
(`POST /api/conversations/:id/context-copy` — перенос выключений из другого
разговора: источник передаётся телом, потому что это данные операции, а не
адрес). Module details: `core-ui:README.md`.

When the context snapshot includes the Web capability, its tool list contains
`mcp__web__web_fetch` and `mcp__web__web_open`. Models with the `gemma-` prefix
also receive `mcp__web__web_search`.

Чтение репозитория проекта из Make: `GET /api/make/:id/project-files?path=`
(листинг машины), `GET …/project-links` (статусы связей) и
`POST …/project-pull` `{paths}`. Мосты `make:projectFiles`,
`make:projectLinks`, `make:projectPull`. Обратного `project-push` и моста
`make:projectPush` больше нет (удалены 2026-09-04): Make в репозиторий не
пишет, иначе общая копия проекта остаётся dirty мимо git. Разбор —
`make:README.md`.

`warnings` снимка считает сервер, и порогов там три разного смысла.
`CONTEXT_PREVIEW_TOKENS_NOTICE` (4000 токенов) — абсолютный: «постоянная часть
велика сама по себе». `CONTEXT_GROWTH_RATIO_NOTICE` (1,5 от среднего по
`turnSizes`, минимум `CONTEXT_GROWTH_MIN_TURNS` = 3 хода) — относительный: он
ловит сегодняшнюю правку, из-за которой каждый ход стал дороже, задолго до
абсолютного порога. Меньше трёх ходов среднее не считается: это была бы
случайная величина. Тест на относительный порог обязан задавать прошлым ходам
реалистичный размер — на фоне ходов по сорок символов базовая постоянная часть
«вырастает» всегда, и проверка «предупреждения ещё нет» падает. Третий —
`CONTEXT_HISTORY_TOKENS_NOTICE` (1000 токенов) плюс условие «история длиннее
постоянной части»: в таком разговоре совет «выключите источники» вреден, потому
что место занимают сообщения, и предупреждение зовёт в новый разговор или к
продолжению сессии движка.

Владелец данных — логин пользователя (`uid(req)` = `req.user.name`); запросы к
разговорам и машинам фильтруются по нему.

`POST /api/images/retouch` (`REST.imageRetouch`, bridge `images:retouch`) принимает `ImageRetouchRequest`: `conversationId`, сохранённое вложение-источник, rectangle/lasso в координатах оригинала, промпт и необязательные вложения-референсы. Формы REST, web и desktop общие (`packages/shared/src/imageRetouch.ts` и `ipc.ts`); desktop renderer использует тот же `installRemoteBridges`. Сервер принимает только файлы текущего разговора либо только что загруженные через `UploadStore`. Успех возвращает `ImageRetouchResult` и атомарно публикует AI-сообщение с image-блоком; проверочная или модельная ошибка возвращает `422` с конкретным `error`, не создавая сообщения.

Первое сохранение обычного локального черновика идёт через
`POST /api/conversations/draft` (`REST.conversationDraft`, bridge
`conversations:createDraft`). Запрос несёт ключ идемпотентности, заголовок,
необязательный проект и первую реплику; сервер в одной транзакции создаёт разговор,
применяет проектные настройки и сохраняет сообщение. Повтор с тем же ключом у того
же пользователя возвращает ранее созданные разговор и сообщения. Формы контракта
находятся в `packages/shared/src/ipc.ts`, маршрут — в
`apps/server/src/routes/rest.ts`.

The same endpoint is the atomic Chat-to-Make handoff when the request carries
`assistantKind: 'make'`. The created conversation has Make scope, inherits the
authorized project and tenant, and stores the first Make request before the model
turn starts. Replaying the idempotency key returns the same conversation with
`created: false`; only the first creation schedules the best-effort project-main
refresh. The subsequent `claude.send` reuses the stored message ID, so the normal
turn queue and Billing origin provide retry and cancellation without a second
execution path. A consumer must not redispatch a replay that already has an AI
response, an active turn or the same queued message; it may dispatch a replay
with only the stored user message to recover a create response lost before the
turn was sent. This prevents duplicate work and charging while preserving retry.

`REST.preview(url)` строит `GET /api/preview?url=…` для same-origin iframe-превью
внешнего HTTP/HTTPS-сайта. Ручка также проходит общий Bearer-гейт; некорректная
схема возвращает `400`, недопустимый адрес — `403`, а недоступный ресурс и
превышенные лимиты — JSON с `error: 'preview_unavailable'` и понятным `message`.
Это транспортный маршрут, а не bridge `window.*`: `WebPreview` использует его как
`src` iframe. Ограничения загрузки и преобразование тела описаны в
[server-internals.md](server-internals.md).

Playwright Reader (изолированный Chromium) добавляет REST-оркестрацию под общим
Bearer-гейтом: `POST /api/browser/:id/start` (идемпотентно поднимает сессию
разговора → `BrowserSessionMetadata`), `POST /api/browser/:id/command` (навигация/
ввод/вкладки/resize; screenshot запрещён — для него отдельный роут),
`POST /api/browser/:id/screenshot` (кадр как data-URL), `DELETE /api/browser/:id`
(остановка). Все проверяют владение разговором и тип `playwright-reader`; без
сконфигурированного browser-runner отвечают `501`, ошибки раннера пробрасываются
статусами 404/409/503/502. Мост `window.browser` (`RendererBrowserBridge`) и
серверная связка — [features/playwright-reader.md](features/playwright-reader.md).

Эти REST-пути обслуживает `apps/playwright-reader`, встроенный в ядро или отдельный
процесс. Во втором случае cookie/Bearer/CSRF проверяет ядро через `/internal/whoami`.
Внутренний контракт в `packages/shared/src/playwrightReader.ts` задаёт
`/internal/playwright-reader/core` (данные ядра) и `/internal/playwright-reader/service`
(`execute`, `screenshot`). RPC закрыты общим `VC_INTERNAL_TOKEN`, методы ограничены
списками контракта, тело — 16 МиБ для PNG. Сервисный RPC есть также у ядра: им
пользуется отдельный Web Reader при встроенном Playwright Reader. Результат Chromium
передаётся в `BrowserActionOutcome.result`, ошибка селектора остаётся ошибкой MCP;
`null` возвращается только для разговора без Chromium-цели и включает обычный relay.

`GET /api/search` (`REST.messagesSearch`) — полнотекстовый поиск по сообщениям:
`q` (ввод пользователя, экранируется на сервере), `projectId` (`none` или пусто —
только беседы без проекта; параметра нет — по всем), `conversationId`, `limit`
(1–50, по умолчанию 20), `cursor` из прошлого ответа. Ответ —
`MessageSearchResult` (`hits` со сниппетами `<mark>…</mark>`, `nextCursor`,
`match` — то, что реально ушло в FTS5). Мост — канал `messages:search`; он же
**отменяет предыдущий незавершённый запрос** (AbortController в `httpApi`), потому
что при наборе с клавиатуры прошлая заявка уже никому не нужна. Детали индекса —
`data-auth.md`.

## WebSocket `/ws`

A question form submits `claude.send` with two IDs. `messageId` identifies the saved user answer and `answerQuestionId` identifies the assistant message that asked the question. A matching answer can start directly with an empty queue. Ordinary messages and replies to a different pending question wait behind it. The server alone sets `fromQueue`.

Один сокет на клиента. **JSON-кадры** — сообщения `{t, ...}`; **бинарные кадры** —
только аудио с микрофона (Int16 PCM). Синтезированный WAV сервер шлёт как
`tts.audio` с base64. Разбор и маршрутизация — `apps/server/src/ws.ts` (тонкий:
кадр → `WsHandlers`), логика — `session.ts`.

Клиент→сервер: `audio.start/stop`, `claude.send/cancel`, `tts.speak/cancel`,
`tts.downloadVoice`, `stt.download`, `cc.tail.start/stop`, `cx.tail.start/stop`,
`pty.start/input/resize/kill`, `preview.result`.

Сервер→клиент: `stt.partial/final/error`, `claude.token/done/error/log/active`,
`tts.audio/error`, прогресс скачивания голоса и модели, `cc.tail`, `cx.tail`,
`agents` (живой список машин), `pty.output/exit/error`, `kb.usage`, `preview.action`.

`preview.action`/`preview.result` — управление панелью веб-превью из хода модели
(инструменты `mcp__browser__*`): сервер рассылает действие кадром `preview.action`
всем сокетам пользователя, клиент с активным чатом исполняет его и отвечает
`preview.result`; мост — `RendererPreviewBridge` (`window.preview`, только web,
в desktop отсутствует). Подписки нет — рассылка по `userId`, как у `kb.usage`.
Relay хранит у pending-запроса `userId`, `conversationId` и `requestId` и игнорирует
ответ другого пользователя, разговора или неизвестного запроса. UI дополнительно
выдаёт каждой смонтированной панели случайный `registrationId`; выполнять действие
может только панель текущего Reader-маршрута, чей id записан активным для вкладки в
`localStorage` (фокус вкладки обновляет claim). Ответ несёт conversation/registration
контекст, поэтому одинаково подключённые вкладки не подменяют активный Web Reader.

The same wire messages also carry actions for Make conversations:
Core issues the preview MCP token for that Make conversation and labels the
LLM request `previewSurface: 'make-preview'`. `server.ts` forwards the optional
`conversationId` from session results into `PreviewActionRelay.resolve`, so
a supplied mismatching conversation cannot settle the request. The Reader Core
bridge maps disconnected or timed-out Make relay requests to
`make_preview_closed`. The Reader-specific active-panel rules above describe
Reader UI; Make panel handler registration belongs to the independent Make/Core
UI owners. See [Make routing](features/make-browser.md#scoped-make-execution).

Самодиагностика из `packages/ui/src/webReaderDiagnostics.ts` выполняет один
последовательный сценарий на same-origin `/api/preview/diagnostics`. Страница
проходит через существующий `/api/preview`, rewrite и DOM bridge без внешнего
сетевого запроса и детерминированно предоставляет цели для read/find/styles,
input/change, submit, click и навигации; открытие повторно сбрасывает URL, а read,
поставленный одновременно с навигацией, проверяет очередь и correlation. Все
действия помечены `diagnostic: true`: iframe временно подавляет их запись в recorder.
Перед сценарием проверяется подготовка preview cookie/auth, а ошибки относятся к
слоям route/active-chat, host, cookie/auth, proxy/network, page-loading, dom-bridge,
action или timeout. Детали действий и UI запуска — [ui.md](ui.md).

Детали действий Web Reader — `web-reader:README.md`;
и [llm.md](llm.md).

`kb.usage` — обращение к базе знаний (авто-инъекция контекста сервером или вызов
`mcp__kb__*` моделью). **Подписки нет**: кадр рассылается по `userId`, как
`claude.usage`, а лишние чаты отсекает стор. Первый кадр обращения приходит со
статусом `pending` («запрашивает…»), терминальный — вторым, с тем же `query.id`;
гонку «REST-снапшот против инкремента» закрывает монотонный `query.seq` внутри
разговора (клиент игнорирует `seq ≤ lastSeq`, upsert по id). Снапшоты —
`GET /api/conversations/:id/kb-usage` и `GET /api/projects/:id/kb-usage`
(изоляция: чужой чат/проект → 404). Детали — `features/kb-usage.md`.

Обращение из работы модели в CI-ране приходит тем же кадром и в тот же чат
(связанный чат задачи, `ci_runs.conversation_id`), но несёт `ciRunId`/`ciStepId`
— панель помечает его источником «CI-ран» и ведёт в ленту рана. Срезы вне чата
— `GET /api/ci/runs/:runId/kb-usage` (один ран, `KbRunUsageReport`) и
`GET /api/projects/:id/tasks/:taskId/kb-usage` (все раны задачи,
`KbTaskUsageReport`); у обоих гейт — членство в проекте, чужому 404. Ран без
связанного чата кадров не шлёт и в телеметрию не пишет — база знаний при этом
работает.

Расход модели в ране (стоимость, токены, число запросов, время работы модели и
шаги CI с длительностями) кадрами не ходит вовсе: он копится в БД по ходам CLI, а
читается снапшотами `GET /api/ci/runs/:runId/report` (`CiRunReport`) и
`GET /api/projects/:id/tasks/:taskId/report` (`CiTaskReport` — все раны задачи с
итогом). Гейт тот же, что у `kb-usage`: членство в проекте, чужому 404, а не
пустой отчёт. Мост — `window.ci.getRunReport` / `getTaskReport`. Детали —
`features/ci-runner.md`.

The optional `claude.send` flag `thin: true` survives queueing and requests
[system prompt replacement](#model-runner-api) for an already text-only Claude
turn with instructions. It leaves tool permissions unchanged.

`claude.send` несёт `verbose?: boolean` — режим консоли, при котором сервер шлёт
поток `claude.log` с активностью агента. Управление ожидающими ходами использует
`claude.queue.edit/delete/now/reorder`; `reorder` передаёт полный список id, а сервер
атомарно применяет его только при точном совпадении текущего набора и всегда
возвращает авторитетный `claude.queue`. При cancel-and-merge событие дополнительно
несёт `removedMessageIds` и новую опубликованную реплику, чтобы все вкладки
атомарно удалили заменённые сообщения. `claude.queue.now` без активного хода
повторяет и упавший (`failed`) элемент: сервер возвращает ему статус `queued`,
ставит первым и снимает паузу очереди (`ChatRepo.retryQueuedTurn`) — dispatch
берёт только `queued`. `claude.done` несёт готовое `message`,
сохранённое сервером: **клиент не сохраняет сообщение сам**.

`claude.active` (снапшот при подключении WS) отдаёт по каждому активному ходу
накопленный `partial` и `activity` — после обновления страницы стрим и счётчик
действий продолжаются с накопленного места. При остановке сервера (деплой,
SIGTERM) `flushInterrupted` сохраняет частичный текст активных ходов в БД с
пометкой `meta.interrupted` — набранная часть ответа переживает рестарт.

Настройки выполнения принадлежат разговору: `Conversation.execTarget` (id машины,
`null` — сервер, `'none'` — команды запрещены), `workdir` и `skillNames`, плюс
переопределение исполнителя/движка/модели `llmEngineId`/`llmProvider`/`llmModel` (`null` — из общих
настроек; модель codex `''` — дефолт из конфига codex) и режима прав
`permissionMode` (`plan`/`acceptEdits`/`bypassPermissions`, `null` — из общих
настроек; страница настроек разговора показывает фактический режим с учётом
серверного форса `plan` для роли user без своей машины — см. `turns.ts`). Фактический
режим также виден бейджем в шапке и быстрым переключателем «План/Разработка» у
композера; «Разработка» означает безопасный `acceptEdits`. Переход из плана в
`bypassPermissions` требует подтверждения. Ответ сохраняет фактический режим в
`Message.meta.request.permissionMode`; UI показывает этот снимок в подписи и для
последнего планового ответа предлагает «Выполнить план» — повтор исходного запроса
после переключения разговора в `acceptEdits`. Для роли user без машины эта кнопка
скрыта, а серверный форс нельзя обойти. Кнопка в шапке открывает отдельную страницу
настроек разговора; рядом с названием чата шапка показывает машину разговора. Мост
`conversations:setExecTarget` сохраняет поля одним `PATCH /api/conversations/:id`.
При отправке `claude.send.execTarget` получает цель активного разговора.

Статус жизненного цикла разговора хранится в `Conversation.status` и меняется
через мост `conversations:setStatus` → `POST /api/conversations/:id/status`.
Допустимые значения задаёт общий список `CONVERSATION_STATUSES`: `planned`,
`developing`, `planning_done`, `development_done`, `done`. После успешного хода UI
автоматически ставит `planning_done` для фактического режима `plan` и
`development_done` для режима разработки; ошибка или отмена статус не меняют.
Мост и ручка остались, но точки входа для ручной смены в UI больше нет: селектор
из карточки чата убран (там теперь режим чата, см.
`core-ui:README.md`), и `conversations:setStatus` зовёт только
автозавершение хода.

`Message.execTarget` — неизменяемый снимок фактической цели конкретного вопроса
или ответа. UI показывает его текстовой подписью и не даёт редактировать.
`Conversation.lastExecTarget` вычисляется по последнему сообщению для read-only
подписи в сайдбаре; списка выбора там нет. Поле
WS опционально: `undefined` означает взять цель разговора, а для legacy-данных —
`settings.execTarget`.

WS дозванивается только при наличии токена сессии (`WsClient` получает геттер
токена; после логина — `ws.reconnect()`).

## Мосты `window.*`

`installRemoteBridges(serverHttp)` в `packages/ui/src/remote/index.ts` ставит
`api, audio, stt, claude, tts, cc, codex, agents, session, fs, pty`. `''` в
аргументе = same-origin (web раздаётся тем же сервером), иначе `VITE_SERVER_URL`.
`http→ws` конвертируется автоматически, включая `https→wss`.

Форма каждого моста описана типами `Renderer*Bridge` в `@shared/ipc` — desktop
реализует те же интерфейсы через IPC. Если добавил метод в мост, но не в тип —
второй бэкенд молча отстанет; поэтому начинай с типа.

Админский реестр LLM-исполнителей ходит тем же `window.api`: каналы
`admin:llmEngines`, `admin:createLlmEngine`, `admin:updateLlmEngine`,
`admin:deleteLlmEngine`, `admin:checkLlmEngineHealth` объявлены в
`packages/shared/src/ipc.ts`, web-мост проксирует их в `REST.adminLlmEngines*`.
Health-check — обычный REST-запрос, а не отдельный WS-канал.

### Заголовки моста собирает только `authHeaders()`

Любой мост, который сам зовёт `fetch`, обязан брать заголовки из
`authHeaders()` (`packages/ui/src/remote/session.ts`): она кладёт и Bearer, и
`x-vc-csrf`. Своя сборка заголовков — источник тихой поломки: в вебе после
перезагрузки страницы Bearer живёт только в памяти, запрос авторизует
cookie-сессия, и без `x-vc-csrf` сервер отвечает 403 `{ error: 'csrf' }` на
каждую мутацию. Так были сломаны все действия панелей QA (`qaBridge`) и
тестовых окружений (`featurePreviewBridge`): кнопка «Запустить» интеграционных
автотестов на проде давала «Не удалось обновить интеграционные автотесты -
csrf», а `POST …/qa/integration/runs` — 403. Регрессия закреплена в
`packages/ui/src/remote/remote.test.ts` рядом с таким же тестом для проводника.

## Сервер↔машина (`/agent`)

The optional top-level fields of `agent.register` are `instanceId`, `pid`,
`startedAt` (Unix milliseconds), `hostname` and `role` (`service`, `manual`
or `handoff`). With complete metadata on both live connections, different
instances receive `agent.duplicate`. Its `other` contains those five fields
and the peer version. The winner receives `action: 'stay'` and the loser
receives `action: 'exit'` followed by WebSocket close 4009. See
[machine lifecycle](machines.md#подключение-и-жизненный-цикл) for priority
and legacy behavior.

Core sends `media.devices`, `media.snapshot`, `media.record`, `media.play` and
`media.stop` with a request ID. Both outcomes use `t: 'media.result'` and the
same ID. Success carries `ok: true` and `result`. Failure carries `ok: false`
and `error`, plus optional `code` (permission_pending, permission_denied,
device_missing, browser_missing or media_failed). Core preserves allowlisted codes
and masks arbitrary agent error text. See [machine access](machines.md#remote-screen-and-browser)
for REST payloads and policy notifications.

Under `/api/agents/:id`, Core exposes `GET screen/capabilities`,
`POST browser/:action` and `POST screen/:action`. The REST body supplies the
command arguments. Core assigns the method and request ID. The agent replies
with `remoteScreen.result` or `remoteScreen.error` and the same request ID.
Core also accepts Agent 0.31 replies with that ID from the same machine:
`browser.result` carries the result, `browser.error` carries a message, and
`screen.result` uses `ok` to distinguish a result from an error.
For `browser.navigate`, `browser.click`, `browser.type`, `browser.key` and
`browser.close`, Agent 0.31 sends `result: {}`. Successful `screen.input` replies
carry `ok: true` and `result: { done: true }`. REST returns HTTP 200 with
`{ ok: true }` in both cases. The `browser.axtree` response preserves
`truncated` and node links (`nodeId`, `childIds`) even when a node omits `role`.
For screenshots, REST decodes the agent's base64 data into an image response
with the supplied JPEG or PNG MIME type and `Cache-Control: no-store`.
See [machine access](machines.md#remote-screen-and-browser).

Core accepts `agent.updateProgress { phase, message? }` from the current registered
socket. The phase can be `download`, `verified`, `new_started`, `new_online`,
`old_stopped`, `rolled_back` or `error`. The existing `agent.updateResult` still
carries outcomes and failure reasons. When rollback follows an error without a
new explanation, Core retains the failure message and the observed phases.
Only an explicit `old_stopped` confirms exit.

The owner can POST to `/api/agents/:id/update` and poll the same URL with GET.
A current or newer agent returns `alreadyCurrent: true` without reinstalling.
For a handoff, the POST response includes the initial `updateStatus`.
GET returns `{ updateStatus }` with null when Core has no snapshot.

Отдельный WS с собственным протоколом (`agentProtocol.ts`): `AgentToServer` и
`ServerToAgent`. Детали (регистрация, политика, версии, PTY) — `machines.md`.

## Начальный каталог PTY

Сообщение `pty.start` на участках client→server и server→agent содержит необязательное поле `cwd`. Сервер проверяет владение машиной и передаёт поле реестру; агент запускает native PTY или pipe-fallback в указанной папке, а при отсутствии поля использует свой корень.

**Проекты и канбан** (REST `projects:*`/`columns:*`/`tasks:*`, WS `board.subscribe`/`board.update`, мост `window.board`) — отдельная подсистема, см. [projects.md](projects.md).


**CI-раннер** (REST `ci:*`, лента рана и консоль) описан в [features/ci-runner.md](features/ci-runner.md). Живые краткие состояния приходят в существующем `board.update`. Пауза рана в ожидании пользователя — WS `ci.interaction` + REST `ciRunInteraction`; сообщение, которое сервер сам дописал в чат (резюме рана), приходит WS-кадром `chat.message` (`{conversationId, message}`, мост `window.ci.onChatMessage`) — открытый чат дописывает его, не перезагружая историю; контекст задачи для шапки связанного чата — `conversations:taskContext` (`GET /api/conversations/:id/task-context`; в ответе есть `conversationId` запрошенного чата — клиент рисует виджет только в нём, см. [ui.md](ui.md)), а метки всех чатов задач для списка бесед (ключ, тип, сводка последнего рана) — `conversations:taskChats` (`GET /api/conversations/task-chats`, статический путь объявлен рядом с параметрическим `/api/conversations/:id`). Feature Run удалён полностью — каналов `features:*`/`agentTasks:*` больше нет.
## AI-помощник формулировки

`POST /api/prompt/suggest` принимает `{ prompt, modifiers }`, где `modifiers` — упорядоченный массив `ModifierPrompt`; UI передаёт только активные элементы. Ответ — `{ variants: Suggestion[] }`. Маршрут требует Bearer-токен, не создаёт разговор и не сохраняет ход. Движок и модель берутся из per-user настроек `aiAssistProvider`/`aiAssistModel`; вызов CLI идёт с `executionDisabled: true` и без session id. Web-мост предоставляет тот же контракт как `window.api['prompt:suggest']`.

## Operations frontend contract

Выделение `@voicechat/operations-app` не меняет REST/WS/SSE, agent или runner protocol. Пакет определяет transport-agnostic client-интерфейсы, но host adapters в этом срезе ещё не реализованы. Публичные hash routes остаются `#/machines`, `#/claude-code`, `#/codex`, `#/kb`, `#/kb/:documentId`, `#/ci`; parser/builder находятся в Operations package, а `packages/ui/src/App.tsx` уже использует parser вместо собственного whitelist для этих URL.

## Личные данные: `/api/me/*`

Человек вправе знать о себе то же, что о нём знает администратор, но весь
префикс `/api/admin/` закрыт привилегией `users:manage`
(`projectPermissionForRequest`, `apps/server/src/users/auth.ts`). Поэтому личные
данные живут отдельной группой:

| Роут | Отдаёт | Где реализован |
|---|---|---|
| `GET /api/me/profile` | `UserProfileInfo`: role, email, dates, limit, live sessions, and machine online/total counts; full machine records are omitted | `apps/server/src/routes/rest.ts` |
| `GET /api/me/security?limit=&group=` | own security log (`SecurityEvent[]`, maximum 500); optional `group=auth|account|machines` filters it server-side | same file |
| `GET /api/me/usage`, `GET /api/usage` | свой отчёт по расходу | там же (`usageForMe`) |
| `GET /api/me/llm-access` | свои запреты моделей | там же |

Имени пользователя в путях нет физически: оно берётся из сессии (`uid(req)`),
поэтому подставить чужое невозможно by design. Мутаций в группе нет — смена
роли, блокировка, удаление и лимит остаются под `requireAdmin`. Права на группу
проверяет `auth.permissions.test.ts` (`/api/me/*` → `null`, то есть любая
аутентифицированная роль), изоляцию данных — `rest.test.ts`.

The account UI treats these routes as independent resources. `me:profile` is
the only request that gates the profile shell. Model access, usage, security
events, and full machine telemetry load for the tabs that consume them and are
cached for the lifetime of the page. The `me:security` renderer bridge accepts
the same optional `group` as HTTP.

Что изменилось в админских ответах вместе с этим: `AdminUserInfo` расширяет
`UserProfileInfo` и содержит `lastSeenAt`/`liveSessions` (агрегат
`db.identity.sessionActivity()`), у машин заполняется `telemetry` (для строки ОС), а
`POST /api/admin/users/:name/block` принимает необязательный `reason` — он
пишется в `details` события безопасности, а не в колонку `users.lock_reason`:
та занята машинным поводом авто-замка (`auto`/`inactive`), и человеческий текст
сломал бы подпись «заблокирован автоматически».

`UsageTotals` пополнился полем `interrupted` (число прерванных ходов). Доли
«успешных» в контракте нет и быть не может: неудавшийся ход сообщения не
создаёт, знаменателя не существует.

## Administration frontend contract

`@voicechat/admin-app` не меняет REST, WebSocket или runner protocol. Публичный `AdminClient` покрывает существующие admin users/role/block/access, read-only machines/history/messages, user/global usage, LLM engines/health и model prices. Host adapter использует прежние `RendererApi` bridges; единственное добавленное имя bridge — `admin:updateUserRole`, которое вызывает уже существующий `PATCH /api/admin/users/:name`. Маршруты Administration строятся и разбираются пакетом для `#/users`, пользователя и вкладок overview/access/machines/usage/history, а также engines/prices/project-types/system. Выборка списка (поиск, роль, статус, порядок) живёт в строке запроса адреса: `#/users?q=&role=&state=&sort=&asc=1`.

`GET /api/admin/security` принимает `group=auth|account|machines` — разбиение
живёт в контракте (`securityGroup`, `filterSecurityGroup` в `packages/shared/src/admin.ts`),
поэтому клиенту не нужно тянуть двести событий ради трёх. `GET /api/admin/users/usage-summary`
принимает `users=a,b,c` — сводку можно сузить до тех, кто виден на экране.

`GET /api/admin/users` не содержит машин: там только счётчики `machinesTotal` и
`machinesOnline`, а сам список отдаёт `GET /api/admin/users/:name/machines`
(`REST.adminUserMachines`) при открытии вкладки. Полный набор машин в списке
людей стоил килобайты на каждого ради одной строки «0 из 2 онлайн».


## Git в рабочей копии: `/api/projects/:id/git/*` (2026-08-31)

Панель кода работает не с «папкой проекта», а с **рабочей копией задачи или сессии** —
той, в которой только что работала модель. Клиент присылает **id копии**, а не путь:
`ws:<ciWorkspaceId>` (запись `ci_workspaces`), `repo:<taskRepositoryId>`
(`task_repositories`, в том числе merge-клоны), `chat:<conversationId>`,
`project:<agentId>` (общая папка проекта на машине). Кодек и обратный разбор —
`parseGitWorkspaceId`/`buildGitWorkspaceId` в `packages/shared/src/gitWorkspace.ts`.

**Формы «произвольный путь на машине» в контракте нет намеренно.** Путь и машину
резолвит сервер из своих таблиц, поэтому «прочитай что угодно на чужой машине»
невозможно конструктивно, а не проверкой. На это стоит отрицательный тест парсера
(`machine:a1:/etc` не разбирается) и тест роута. Если такая цель когда-нибудь
понадобится, правильный путь — короткоживущий токен цели, который сервер выдаёт после
проверки `policy.allowedDirs`, а не сырой путь в каждом запросе.

Роуты (`REST.projectGit*`, обработчики — `apps/server/src/routes/projectGit.ts`):

| Метод и путь | Что делает |
|---|---|
| `GET …/git/workspaces` | рабочие копии проекта; только БД, машины не опрашиваются |
| `GET …/git/status?workspace=` | ветка, HEAD, upstream, ahead/behind, изменения, коммиты сверх базы |
| `GET …/git/branches?workspace=&refresh=1` | локальные и удалённые ветки; `refresh` добавляет `git fetch` |
| `GET …/git/tree?workspace=&dir=&ref=` | один уровень дерева файлов ревизии |
| `GET …/git/file?workspace=&path=&ref=` | содержимое файла: из ревизии или из рабочей копии |
| `GET …/git/diff?workspace=&path=&base=` | две версии файла для side-by-side сравнения |
| `POST …/git/file` | запись файла (через fs-канал агента, но с гейтами панели) |
| `POST …/git/checkout` | переключение ветки; грязное дерево — только с `confirmDirty` |
| `POST …/git/branch` | создать ветку и перейти на неё |
| `POST …/git/commit` | `add` выбранных путей + `commit` от имени человека |
| `POST …/git/push` | `HEAD:refs/heads/<branch>` + сверка SHA в origin |

Каналы моста — `projects:git*` (`packages/shared/src/ipc.ts`, реализация
`packages/ui/src/remote/httpApi.ts`, фейк `packages/ui-foundation/src/test/fakeApi.ts`).
WS-сообщений у панели нет: состояние перечитывается кнопкой «Обновить» и после каждой
мутации (сервер возвращает свежий статус в ответе — иначе UI на секунду показывал бы
устаревшее состояние).

Скрипты `apps/server/src/git/scripts.ts` на macOS-машинах исполняет zsh, поэтому
переменная перед двоеточием всегда пишется в фигурных скобках (`"${VC_GIT_BRANCH}:refs/…"`):
в zsh `$VAR:r…` — модификатор, и refspec превращался в `refs/heads/devefs/…`
(checkout удалённой ветки падал `couldn't find remote ref`). Правило проверяет
`scripts.test.ts`.

Гейты по слоям: право `repository:write` на любой POST и возможность проекта `git` —
из карт `projectPermissionForRequest`/`projectFeatureForRequest` (`users/auth.ts`,
таблицы в `auth.permissions.test.ts`); членство в проекте, доступ к машине, режим
шаринга, политика машины и занятость каталога раном — в `resolveGitTarget`
(`apps/server/src/git/workspaceService.ts`). Коды отказов: `workspace_not_found`,
`machine_offline`, `path_missing`, `not_a_repository`, `workspace_released`,
`workspace_busy`, `read_only_workspace`, `read_only_machine`, `dirty_worktree`,
`protected_branch`, `push_rejected`, `push_not_confirmed`, `git_credentials_missing`,
`git_locked`, `nothing_to_commit`, `command_denied`, `git_busy`, `git_timeout`.

## Make (2026-08-26)

**Ревью в Сценариях.** GET `/api/conversations/:id/review-runs/:runId`
возвращает `{runs}` с одной записью либо пустым массивом. Маршрут проверяет
доступ к Make и принадлежность разговора пользователю и тенанту. Проект
определяется по разговору. В `ReviewRuns.recent(runId)` фильтр по ID применяется
до LIMIT 20, с теми же user_id, conversation_id, project_key и сроком хранения
семь дней. Ответ содержит шаги, попытки, события и canResume. Чтение не
захватывает запуск и не меняет снимок. Подготовка продолжения в Студии
открывает черновик исходного разговора Make.

REST: `REST.makeState/makeFile/makeRename/makeSnapshots/makeRestore/makeReset/makePreview/makeExport`
(`protocol.ts`), мост `window.api['make:*']` (`ipc.ts`, `httpApi.ts`), WS `make.changed
{conversationId, rev, paths}` (`SERVER_MESSAGE_TYPES`), мост `window.make.onChanged`
(`RendererMakeBridge`, `remote/index.ts`). `LlmRunBody.makeMcpUrl` — MCP-эндпоинт `/mcp/make`.
`AssistantKind` дополнен `'make'`; `conversations:create` принимает его.
Вторая итерация: `REST.makePublish` (POST/DELETE `/api/make/:id/publish`), `REST.makeCheck`
(`GET …/check` → `MakeCheckIssue[]`), `REST.makeTemplate` (POST `…/template {template}`), мосты
`make:publish/unpublish/check/template`; `MakeProjectState.published: MakePublication|null`.
Публичная раздача — `GET /p/<token>/*` (`MAKE_PUBLIC_PREFIX`, вне `/api`, без auth и без инспектора).
Тот же контент по человекочитаемому адресу `GET /s/<slug>/*` (`MAKE_SLUG_PREFIX`, п.25): slug задаётся в `POST /api/make/:id/publish` (`{ snapshotId, slug, password }`; `slug`/`password` — `undefined` не трогать, `null` снять, строка установить; slug — `isValidMakeSlug`, занятый другим проектом → 409 `exists`). Публикация с паролем отдаёт на HTML-запросы форму (401), на остальное — 401 text; `POST /p/<token>/__auth__` и `/s/<slug>/__auth__` с urlencoded `password` ставят cookie `vc_pub_<token>` (sha256 от токена и хэша пароля — смена пароля разлогинивает всех) и редиректят на `?next`. Открытие `index.html` увеличивает `views` в `.publish.json`; там же (roadmap-3 п.3) ведутся `days` (просмотры по дням UTC, последние 90) и `referers` (хост из заголовка `Referer`, топ-20; заходы с хоста самого сервера и без реферера — не считаются) — наружу это `MakePublication.stats { days[], referers[] }`. Форма пароля ограничена `SlidingWindowLimiter` (10 попыток за 10 минут на `ip:token`, roadmap-2 п.3): сверх лимита `__auth__` отвечает 429 той же формой с текстом «подождите N с» и `Retry-After`; лимитер подменяется через `MakeRoutesDeps.passwordLimiter`. `MakePublication` содержит `slug`, `slugUrl`, `passwordProtected`, `views` и `history` (roadmap-2 п.11: записи `{ at, snapshotId, snapshotLabel }` добавляются, когда меняется, что отдаётся — снимок или «живая»; смена slug/пароля историю не пополняет; хранится до 30 последних); хэш пароля наружу не отдаётся.

**Дизайн карточки ↔ Make (2026-08-31).** REST: `REST.taskDesigns` / `REST.taskDesign`
(`GET/POST /api/projects/:id/tasks/:taskId/designs`, `DELETE …/designs/:linkId` → `TaskDesignLink[]`),
`REST.projectDesignSources` (`GET /api/projects/:id/design-sources` → `ProjectDesignSource[]`),
`REST.makeTaskLinks` (`GET/POST /api/make/:id/task-links`, `GET …/task-links/tasks`,
`DELETE …/task-links/:linkId`). Мосты: `tasks:designs/linkDesign/unlinkDesign`,
`projects:designSources`, `make:taskLinks/linkTask/linkableTasks`. Адрес превью страницы
собирает `makeDesignPreviewUrl(conversationId, path)` (`protocol.ts`) — одна функция на UI
и на промпт модели. Связать можно только Make-проект, привязанный к тому же проекту (иначе
400 с текстом), а участники проекта получают на такой Make-проект доступ `viewer`, включая
`GET /api/preview/make/:id/*`. Module details: `kanban:README.md`.

**Мок-API проекта (п.29).** Если запрошенного файла нет, превью (`/api/preview/make/:id/*`) и публикация (`/p/…`, `/s/…`) ищут `mock/<путь>.<METHOD>.json` → `mock/<путь>.json` → `mock/<путь>/index[.<METHOD>].json` (`mockCandidates` в `@shared/makeMock`) и отдают JSON с `x-vc-mock: 1`. Файл — либо тело как есть, либо конверт `{ "$status", "$headers", "$delay" (≤ 5000 мс), "$body" }` (`unwrapMockEnvelope`). Не-GET методы (`POST/PUT/PATCH/DELETE`) на этих путях отдают только моки; на публикации `__auth__` обрабатывается тем же маршрутом (`publicMutation`). На публикации со закреплённым снимком моки берутся из снимка. Битый JSON мока → 500 с текстом ошибки. Прямой запрос файла `mock/…` мокам не подлежит (отдаётся как обычный файл).

**Persist-коллекции (roadmap-2 п.12).** Файл `mock/<база>.json` вида `{ "$collection": true, "$body": [ … ] }` превращает `api/<база>` в CRUD: `GET` — список, `POST` — добавить (id генерируется, если не передан) → 201; `api/<база>/<id>`: `GET`/`PUT`/`PATCH`/`DELETE` (204). Каждая мутация переписывает файл через `workspaces.write` (→ `make.changed`, снимок за ход не делается). Разбор пути — `collectionCandidates` (`@shared/makeMock`): сначала сам путь как коллекция, затем родитель + последний сегмент как id. На публикации (`/p/`, `/s/`) коллекции только читаются — не-GET отвечают 405: анонимные посетители не пишут в проект. Проверяется раньше обычных `mock/<путь>[.METHOD].json`; тело запроса передаётся из превью-маршрутов (`resolveMock(..., body)`).

### Current Make storage quotas

Make 1.3.1 enforces 256 MiB per project (`MAKE_LIMITS.maxProjectBytes`) and 2 GiB per user across all owned Make projects (`MAKE_LIMITS.maxUserBytes`). The project total includes files, `.snapshots`, and `.shots`; a single file is limited to 2 MiB, with at most 400 files, 50 retained snapshots, and eight directory levels. These values are defined in the Make owner repository and must be checked against the running Make version before answering a production quota question. Historical plans and logs describe earlier 64 MiB and 512 MiB limits; they are not current configuration. A chat message cannot change either server-enforced limit. `GET /api/make/:id/usage` reports the current project usage and limit to an authorized caller; the Make assistant's file tools do not expose the running build version or this endpoint directly. Exceeding a quota returns `MakeError('quota')` as HTTP 413; `POST /api/make/:id/cleanup` can remove selected snapshots, story PNGs, and unused assets while preserving a snapshot pinned by a publication. User usage sums `usage.totalBytes` across the owner's Make projects. `AdminMakeStats.userLimitBytes` exposes the user limit for the admin warning at 80%.

**Комментарии к элементам превью (п.32).** `GET/POST /api/make/:id/comments`, `PATCH/DELETE /api/make/:id/comments/:commentId` → `{ comments: MakeComment[] }` (`id, selector, elementLabel, text, author = uid, createdAt, resolved`); хранятся в `.comments.json` проекта (переживает `reset`, как `.publish.json`), лимит 500. Любая мутация комментариев рассылает `make.changed` с `paths: ['.comments.json']` (`MAKE_COMMENTS_SYNC_PATH`) и текущим `rev` — панель в других вкладках перечитывает список, не перезагружая превью (roadmap-2 п.7). Мосты `make:comments` / `make:commentUpdate` / `make:commentRemove`. **Presence вкладок (roadmap-2 п.14).** `POST /api/make/:id/presence { clientId, path, editing, leave? }` — heartbeat вкладки (панель шлёт раз в 15 с и при смене файла/грязности, `leave: true` при размонтировании); `MakeHub.heartbeat` держит живые вкладки в памяти (TTL 45 с) и рассылает всем сокетам владельца WS-кадр `make.presence { conversationId, clients: MakePresenceClient[] }` (`clientId, user, path, editing, at`). Мост `make:presence`, событие — `window.make.onPresence` (необязательное у старых хостов). Инспектор превью понимает два новых сообщения родителя: `vc-make.pins { items: [{ selector, n, text, resolved }] }` — рисует нумерованные метки поверх элементов (fixed-слой, пересчёт на scroll/resize) и `vc-make.highlight { selector }` — прокрутка к элементу и красная обводка на 1,6 с.

**Rate-limit импорта (п.39).** `POST /api/make/:id/import` и `/import-url` ограничены на пользователя скользящим окном (`apps/server/src/make/rateLimit.ts`, `SlidingWindowLimiter`): 10 ZIP-импортов и 20 импортов по URL за 10 минут; сверх — 429 `{ error }` с заголовком `Retry-After` (секунды). Лимитеры подменяются через `MakeRoutesDeps.importLimiter/importUrlLimiter`; счётчик в памяти процесса — перезапуск сервера его сбрасывает.

**Read-only ссылка внутри sislexa (п.33).** `POST/DELETE /api/make/:id/share` (владелец) → `MakeProjectState.shared: { token, createdAt, url: '#/make-shared/<token>' }`; хранится в `.share.json` + индекс `.published/share-<token>.json`, переживает `reset`. Чтение любым вошедшим пользователем: `GET /api/make/shared/:token` → `MakeSharedState` из `packages/shared/src/make.ts`; кроме прежних `token`, `owner`, `title`, `role`, `conversationId`, `files`, `snapshots` и `rev`, состояние содержит нормализованные `stack` и `uiKit` для отображения конфигурации в share-view. Файлы и stories читаются через `GET …/file?path=` и `GET …/stories`; превью — `GET /api/preview/make-shared/:token/*` (cookie превью; `previewSession` в `users/auth.ts` теперь принимает префикс `/api/preview/make` — и `/make/`, и `/make-shared/`), включая `__stories__`/`__gallery__` и моки. Записи по токену нет ни одной — кроме именных грантов (roadmap-3 п.6): `POST /api/make/:id/share/grants { user, role: 'editor'|'viewer'|null }` (владелец; пользователь проверяется по `db.getUser`) пишет `grants` в `.share.json`; `MakeSharedState.role`/`conversationId` говорят получателю, кто он. Маршруты файлов/снимков/комментариев/presence проверяются `access(userId, id, reply, level)`: владелец — всё, редактор — уровень `editor` (запись файлов, снимки, комментарии), зритель — только `viewer` (чтение); публикация, шаринг, очистка, удаление — по-прежнему `own`. Мосты `make:share/unshare/shareGrant/shared/sharedFile/sharedStories`.

**PWA в экспорте (п.35).** `GET /api/preview/make/:id/export.zip?vite=1&pwa=1` (оба флага независимы): `exportZip({ vite, pwa })` добавляет `manifest.webmanifest`, `sw.js` (index — network-first, остальное — cache-first) и `icon.svg` (первая буква названия на `theme-color`) — для Vite в `public/` с абсолютными ссылками, для статики рядом с `index.html` с относительными. Ссылки (`<link rel=manifest>`, `theme-color`, `apple-mobile-web-app-capable`, регистрация SW не на `file:`) инъектируются только в копию `index.html` в архиве — файлы проекта не меняются. Название и цвет — `detectPwaMeta` (`<title>`, `meta theme-color`, иначе `--accent` из CSS). Чистые функции — `@shared/makePwa`.

**Метрики Make в админке (п.38).** `GET /api/admin/make/stats` (только admin) → `AdminMakeStats`: число проектов, байты по составляющим (файлы/снимки/PNG стори), публикации, read-only ссылки, просмотры, квота, `byUser[]` (владелец через `db.conversationOwner`) и `top[]` — 10 самых тяжёлых проектов. Считается обходом `<dataDir>/make/*` в `MakeWorkspaces.adminStats(ownerOf)`; `registerAdminRoutes` получает замыкание пятым аргументом. Мост `admin:makeStats`; `AdminClient.makeStats?` необязателен — `adminStore` грузит метрики вместе со списком пользователей и при ошибке кладёт `null`, не роняя дашборд. UI — секция «Make-проекты» в `UsersAdmin` (только для admin, когда пользователь не выбран). Те же цифры для Prometheus — `GET /api/admin/make/metrics` (roadmap-2 п.17): `text/plain; version=0.0.4`, гейджи `voicechat_make_*` (проекты, байты по составляющим, публикации, просмотры, квоты, по пользователям с меткой `user`), формат — чистая `formatMakeMetrics` в `apps/server/src/make/metrics.ts`; скрейпер ходит с Bearer-токеном администратора (`/api/health` остался публичным и данных о проектах не раскрывает).

**Импорт репозитория GitHub (п.27).** `POST /api/make/:id/import-url` распознаёт ссылки `github.com/<owner>/<repo>[/tree/<branch>[/<subdir>]]` (`parseGithubUrl` в `@shared/makeGit`) и вместо HTML-импорта скачивает ZIP ветки с `codeload.github.com` (`githubArchiveUrls`: указанная ветка, иначе `main`, при 404 — `master`; лимит 12 МБ), снимает общий корень архива (`stripCommonRoot`) и, если в ссылке подкаталог, оставляет только его (`importFromGithub` в `make/importUrl.ts`). Приватные репозитории и push в git не поддерживаются — нужны учётные данные пользователя.
`REST.makeUpload` (POST `/api/make/:id/upload {path, dataBase64}`, bodyLimit 4 МБ) → мост `make:upload` —
бинарники из панели; на сервере `MakeWorkspaces.writeBuffer` (общие лимиты с `write`).
`REST.makeSearch` (`GET …/search?q=&regex=1&matchCase=1` → `{matches: MakeSearchMatch[]}`; `POST …/replace` принимает `regex`/`dryRun`, с `dryRun` возвращает `preview: MakeReplacePreviewLine[]` без записи), `REST.makeStories` (`GET …/stories` →
`{files: MakeStoryFile[]}`), `REST.makeStoriesPage` (`/api/preview/make/:id/__stories__`, cookie) — мосты
`make:search`, `make:stories`. Ещё: `REST.makeSnapshotDiff` (GET `…/snapshots/:sid/diff` → `MakeSnapshotDiff`),
`REST.makeSnapshotFile` (GET `…/snapshots/:sid/file?path=` → `MakeFileContent`), `REST.makeRestoreFile` (POST `…/snapshots/:sid/restore-file {path}`), `REST.makeImport` (POST `…/import
{dataBase64, mode}`, bodyLimit 12 МБ), `REST.makeImportUrl` (POST `…/import-url {url, mode}`), `export.zip?vite=1`;
мосты `make:snapshotDiff/restoreFile/import/importUrl`. Сообщение iframe → панель: `vc-make.console`. Константы `MAKE_TRANSPILED_EXTENSIONS`, `MAKE_STORIES_PAGE`, `MAKE_REACT_IMPORT_MAP`.

**Сессии (auth-roadmap п.4).** `REST.sessionList` (`GET /api/session/list` → `{ sessions: SessionInfo[] }`, у текущей `current: true`), `REST.sessionLogoutAll` (`POST`), `REST.sessionRevoke(sid)` (`DELETE /api/session/:sid`), админские `REST.adminSessions(user)` и `REST.adminSessionRevoke(sid)`; IPC `admin:userSessions`, `admin:revokeSession`; мост `RendererSessionBridge.sessions/logoutAll/revokeSession` (опциональные — в desktop их нет).

## Канбан-ассистент: `widget.action` / `widget.result` и `assistant.orchestration`

Сервер → клиент `widget.action { conversationId, projectId, requestId, action }`
— действие ассистента в интерфейсе (`WidgetUiAction`: `read-state`, `navigate`,
`run-command`, `open-task`, `close-task`, `confirm`). Кадр уходит всем клиентам
пользователя; выполняет его тот, у кого открыт проект разговора, остальные
отвечают отказом. Клиент → сервер `widget.result { conversationId, requestId,
ok, result?, error? }`, где `result.surface` — снимок экрана после действия, а
`result.confirmed` — ответ на запрос подтверждения. Мост — `window.widgetUi`
(`RendererWidgetUiBridge`, только web).

Confirmation requests carry `expiresAt` (Unix milliseconds); the public field is
optional for compatibility. `WidgetUiRelay` waits five minutes by default for
`confirm`, versus 15 seconds for other actions. Kanban reaches this Core relay
through `widgets.uiRequest` in `apps/server/src/kanbanBridge/internal.ts`.

On expiration, the relay clears the timer and pending request, returns `ok:false`
with an error explicitly saying that the action was not performed, this is neither
a user rejection nor an orchestration failure, and the tool may be called again.
It sends `widget.action.expired` to the requesting user's currently subscribed
clients, identified by conversation, project and request; other users receive no
event. There is no automatic retry. `resolve()` checks the absolute deadline
before accepting a result, including when the timer callback is delayed; later
results cannot revive a settled request. Explicit rejection remains a successful
UI response with `confirmed:false` and produces no expiration event.

`packages/shared/src/protocol.ts` declares the event and registers its message
type; `packages/shared/src/ipc.ts` exposes optional
`RendererWidgetUiBridge.onExpired` for compatibility with older hosts. These
contracts enable UI expiration handling but do not implement the dialog. Rendering
an expired state and guarding clicks belong to `sislexa-core-ui`; those consumer
changes are not present in this Core diff. Regression coverage is in
`apps/server/src/mcp/widgetUiRelay.test.ts` (normal timeout, delayed timer with a
late acceptance, user isolation, explicit rejection) and
`packages/shared/src/protocol.test.ts` (event registration).

Клиент → сервер `widget.surface { conversationId, projectId, surface }` — экран
сменился во время хода: без него модель весь ход считает открытым тот раздел,
что был на момент реплики. Сервер принимает кадр только от владельца разговора.

Сервер → клиент `assistant.orchestration { plan }` — прогресс плана работ
ассистента. REST: `GET /api/projects/:id/orchestrations` (список планов),
`POST /api/orchestrations/:planId/cancel` (остановить),
`POST /api/conversations/:id/assistant-autonomy` (тумблер «Автопилот»); мосты —
`orchestrations:list`, `orchestrations:cancel`, `kanbanAssistant:setAutonomy`.
Детали — [features/kanban-assistant.md](features/kanban-assistant.md).

## Кадр `project.membership`

`{ t: 'project.membership'; v: 1; projectId }` — состав участников или роль в
проекте изменились, клиенту надо перечитать проект (`projects:get`) и список.
Адресуется по членству, как `task-preparation.notifications.invalidate`, и
шлётся **вместе** с ним: у кадров разный смысл (список уведомлений против роли),
и подменять один другим нельзя. Источник — `NotificationHub` с признаком
`kind: 'membership'`; его ставит проводка `membershipChanged` в `server.ts`.

**Сессии и устройства.** REST: `GET /api/session/list`, `POST /api/session/logout-all`
(тело `{ includeCurrent?: boolean }` — гасить ли текущую вместе с остальными),
`DELETE /api/session/:sid`, `PATCH /api/session/:sid { label?, trusted? }`
(имя устройства и доверие; чужая сессия отвечает 404, как несуществующая), плюс
админские `GET /api/admin/users/:name/sessions` и `DELETE /api/admin/sessions/:sid`.
Все мутации по cookie-сессии требуют заголовок `x-vc-csrf`. WS: `sessions.update`
(лёгкая инвалидация списка) и адресный `session.revoked { sid }` — приходит только
тому соединению, чью сессию завершили, поэтому WS-сессия знает свой `sid`.
Ещё роуты: `GET /api/session/:sid/history` (события журнала этого устройства),
`DELETE /api/admin/sessions/:sid/trust` (админ снимает доверие),
`GET /api/session/list?ended=1` (добавляет `ended` — завершённые
сессии) и `POST /api/session/panic` («это не я»: гасит всё и требует смену
пароля). Мост: `window.session.sessions/logoutAll/revokeSession/renameSession/
trustSession/endedSessions/panicSessions/onSessionsChanged` — все необязательные, desktop их не реализует, и UI-модуль
скрывает действия по `store.capabilities`.

## Студия картинок (2026-09-03)

Контракт в `packages/shared/src/imageStudio.ts`: kind/scope `images`,
`isImageStudioPath` (png/jpg/jpeg/webp/gif/svg), лимиты
`IMAGE_STUDIO_LIMITS` (12 МБ файл, 128 МБ галерея), `imageStudioMime`.
REST (`apps/server/src/routes/imageStudio.ts`, все — только владельцу
разговора с `assistantKind === 'images'`, иначе 404): `GET
/api/image-studio/:id/files`, `GET|POST|DELETE .../file` (GET отдаёт байты с
mime, POST принимает `{path,dataBase64}` под bodyLimit 20 МБ), `POST
.../rename`, `POST .../generate` `{prompt,name?}`, `POST .../edit`
`{path,prompt}` — правка пишет НОВЫЙ файл (`freeName`), оригинал цел. Ошибки
хранилища мапятся кодами: 413 `too_big|quota`, 400 `bad_name|empty_prompt`,
404, 502 от генератора. Итерация 4: на разговор допускается один активный ран
generate/edit (второй — 409); `POST .../cancel` отменяет его (ран отвечает
410 «Генерация отменена»); у файлов есть происхождение `prompt?`/`source?`
(sidecar `.studio-meta.json` в папке галереи; rename переносит, delete
удаляет). Важно: `handle.cancel()` CLI-клиентов глушит onDone/onError
(finished=true), поэтому генератор реджектит свой промис сам. Итерация 8:
запись в хранилище проверяет магические байты содержимого (PNG/JPEG/GIF/WebP/
SVG-текст) — мусор под видом картинки получает 400 `bad_media`; промпт
generate/edit ограничен `IMAGE_STUDIO_LIMITS.maxPromptChars` (4000, 400 с
текстом); в тестах студии сеются валидные PNG-байты (см. PNG_BYTES/png()
в тест-файлах) — Buffer.from('строка') sniffing не пройдёт.

Публикация галереи (итерация 12, 2026-09-03): `POST|GET|DELETE
/api/image-studio/:id/publish|publication` (владелец); публичная страница —
`GET /g/<token>/` (готовый HTML, noindex, счётчик просмотров под локом — урок
Make) и `GET /g/<token>/file?path=`. Токен и просмотры — sidecar
`.studio-publish.json` + индекс `<root>/.published/<token>.json`; повторный
publish не ротирует ссылку, unpublish гасит страницу и файлы. Просмотр со
страницы считается фоном (`void store.countView(...)` в маршруте `/g/:token/`),
поэтому читать `publication` сразу после ответа страницы — гонка: тест ждёт
очередь мутаций публикации через `store.publishSettled(id)` (метод добавлен
2026-09-06 после плавающего падения `imageStudio.test.ts` с `views = 0`).
Auth-hook
закрывает только `/api/*`, поэтому `/g/` публичен без правок auth. Мосты
`imgstudio:publish|publication|unpublish`. В dev vite-прокси проксирует
`/p/`, `/g/`, `/s/` на бэкенд — иначе публичные ссылки на порту Vite были 404.
Итерация 14: публикация принимает `password` (undefined — не трогать, null —
снять, строка ≥4 симв. — задать; хранится только хэш с солью) и снимок
`title` чата (заголовок публичной страницы); страница и файлы под паролем
отвечают 401 с формой (`POST /g/<token>/__auth__`; с 2026-09-05 попытки
ограничены — десять за десять минут на «IP + токен», дальше 429 с `retry-after`, cookie-гейт
`vc_gal_<token>` = sha256(gate:token:hash), Max-Age 30 дней — смена пароля
разлогинивает всех); publication/publish отдают `passwordProtected`. Файлы галереи (`GET /g/<token>/file?path=`) с 2026-09-05 отдаются с ETag и `private, no-cache` (повтор — 304) и помечены `x-robots-tag: noindex, noimageindex`. Мосты `imgstudio:*` в `ipc.ts`; `imgstudio:read` в
web-клиенте — авторизованный fetch → base64 (см. ui.md). Корзина: `GET
/api/image-studio/:id/trash` (элемент — `{name, deletedAt, size}`; размер
добавлен 2026-09-05: корзина ест ту же квоту разговора, и «сколько освободит
очистка» без него с экрана не ответить), `POST .../restore` и (итерация 38,
2026-09-04) `POST .../trash/purge` — тело `{}` чистит корзину целиком, `{name}` — один файл;
ответ `{removed, items}`. Очистка сделана отдельным методом, а не флагом
удаления: иначе промах по кнопке «удалить» уносил бы файл совсем. Пустая
корзина — не ошибка (кнопка не обязана знать про гонки), а неизвестное имя даёт
404. POST
`/api/conversations` принимает `assistantKind: 'images'`;whitelist строк БД
и CHECK по scope расширены (см. data-auth.md).

## Поток кадров Playwright Reader

`GET /api/browser/:id/frames` — авторизованный долгоживущий NDJSON-канал с
`application/x-ndjson`. Запись содержит монотонный `seq`, необязательные
`dataUrl`, сведения страницы и status сессии; точные типы и адрес маршрута живут
в `packages/shared/src/ipc.ts` и `packages/shared/src/protocol.ts`. Web-мост в
`packages/ui/src/remote/index.ts` переподключается после обрыва, передаёт
последний sequence и не доставляет повторные или не-image кадры. Разовый
screenshot остаётся совместимым fallback для host без `subscribeFrames`.

## File storage contract

POST `STORAGE_REST.fileUrl(spaceId)` accepts `{operation: 'read', path}` or
`{operation: 'write', path, size, mimeType, ifMatch?, createOnly?}` and returns
`StorageDirectUrl`: `{url, method, headers?, expiresAt, uploadId?}`.
Send raw bytes with the returned headers for PUT, then POST
`STORAGE_REST.fileCommit(spaceId)` with `{uploadId}`; the response is the
published `StorageEntry`. Direct writes are limited to 64 MiB. Direct GET
supports one byte range. A node without `publicUrl` returns the ordinary Core
file URL and revision headers, without uploadId: use normal Core authentication
and do not call commit. Core still checks write permission, quota and placement
before returning that fallback; the actual PUT repeats these checks.
Raw PUT/GET file bodies stream through Core to the node. Optional Content-Length
allows early size/quota/placement checks; unknown lengths are counted while
streaming. Exceeding the configured file limit returns `file_too_large` (413).
`MAX_STORAGE_FILE_BYTES` is the 1 GiB default; `storageMaxFileBytes` validates host
configuration as a positive safe integer. The default owner quota remains 100 MiB.

`packages/shared/src/fileStorage.ts` defines the file storage service: pooled storage
nodes (cluster capacity is the sum of online node capacities), per-user quotas from
Identity (`storageQuotaBytes`, default `DEFAULT_STORAGE_QUOTA_BYTES` = 100 MB, charged
to the space owner), spaces (`personal`, `chat`, `make-project`) and shares with
`read` or `write` permission for a user or for anyone signed in with a link.
`STORAGE_REST` is the Core REST surface (raw file bodies, `If-Match` revisions);
`FILE_STORAGE_NODE_PATHS` is the node API with scope `STORAGE_NODE_SCOPE`. Chat
history references stored files through `MessageAttachment.storage` /
`UploadInfo.storage`. The rollout plan and task split are in
[file-storage-service](../plans/file-storage-service.md).

## Conversation message branches

Messages form a server-side tree through messages.parent_message_id. Siblings with the same parent and role are alternatives; branch_selected records the selected child. Only the selected root-to-leaf path has state = published, so all existing history/context queries continue to send only the active path to the model. Other variants use state = branched and remain stored. Startup migration message_branches_v1 links legacy linear histories without changing their visible order. A message is active when it and every stored ancestor are selected; a missing parent ends the walk, and system notes or dequeued turns attach to the current active leaf instead of disappearing. Deleting a published message removes that message and the history suffix by history_position, including queued/failed rows, rather than reparenting children. It clears the resumable session and summary; REST publishes the remaining sanitized chat.history to the owner's connections. Ordinary appends only deselect siblings below the leaf and do not rescan the conversation.

POST /api/conversations/:id/messages/:messageId/branch accepts { action: edit | retry | select, text? } and returns the complete active message path. edit is allowed for a user message and creates a sibling with copied attachments, metadata and execution target; retry is allowed for an AI message and temporarily ends the active path at its parent; the next saved AI reply becomes the selected sibling. select selects an existing sibling and restores its previously selected descendants. Every mutation clears the resumable model session.

Active messages with alternatives carry Message.branch { index, count, previousId, nextId }. Core emits chat.history { conversationId, messages } to all authenticated connections of the owner after a mutation; service-only message metadata is stripped from this frame like chat.message.

