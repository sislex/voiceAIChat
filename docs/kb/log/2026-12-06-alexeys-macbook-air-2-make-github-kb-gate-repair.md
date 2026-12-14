---
title: make-github-kb-gate-repair
date: 2026-12-06
machine: alexeys-macbook-air-2
author: voicechat-ci
---

# make-github-kb-gate-repair

## Repair scope

The workflow reached the strict KB check and reported stale topics after
`e97150c24`. Reviewed each listed topic's frontmatter and current domain
description against the affected code. This repair changes documentation only.

The implementation review covers the e97150c24 diff in server wiring,
database construction/schema, Agent registry, Shared contracts and Make bridge.
The prior area delta from 2a301bebb to the task parent contains the CMD installer
route/helper, its barrel export and tests; no server wiring, turn, LLM or
Kanban-bridge behavior changed in that interval. The older Shared/project range
from bcf33d616 adds only storage path rebasing in chat/environments repositories.
The conversation-group-specific paths from d09aad7a have no additional delta.
The conventions range from 5a2d5a143 changes only package.json among its areas:
minimal launcher scripts, tooling membership, owner pins and gate:dev-release.

## Per-topic evidence

| Topic | Reviewed evidence and reconciliation |
| --- | --- |
| agent-api-access | server.ts only adds GithubService and routes; protocol.ts adds personal GitHub paths and the CMD installer constant. Identity token admission is unchanged. |
| architecture | server.ts injects GithubService into LocalMakeCore; package.json adds minimal/dev-release scripts and updates owner pins. Added the GitHub service boundary. |
| clients | server.ts registers the GitHub metadata/defaults routes. Added the consumer/UI ownership boundary. |
| conventions | package.json defines gate:dev-release as typecheck, build and server.test.ts; minimal scripts and their tooling tests were added. Documented these separately from task gates. |
| conversation-groups | schema.ts adds only github_* tables; database.ts adds only the github port; protocol.ts adds unrelated routes. Group/archive contracts and repository logic are unchanged. |
| deploy | server.ts creates GithubService; github/service.ts reads token/App/organization/quota environment variables. Added explicit runtime configuration and key-file requirements. |
| features/ci-runner | registry.ts adds a separate pendingGitRun map and direct socket relay; database/schema/protocol additions do not select CI stages. |
| features/feature-preview | registry.ts adds Git request correlation and disconnect cleanup; no preview manager/tunnel lifecycle changes. |
| features/kanban-assistant | server/db/protocol additions introduce GitHub access. Widget context, Kanban bridge and turns have no new delta. |
| features/kb-usage | server.ts and db construction/schema gain GitHub support; KB telemetry handlers and tables are unchanged. |
| features/llm-runners | the sole new server.ts wiring is GithubService; runner transports and configuration are unchanged. |
| features/make-browser | server.ts injects GitHub separately into LocalMakeCore; Make browser bindings and turn routing are unchanged. |
| features/manual-qa | schema/database/server additions are confined to GitHub; retained QA tables and Kanban-owned writers are unchanged. |
| features/merge-runner | schema/database/server/protocol changes add GitHub; merge contracts and bridge feed are unchanged. |
| features/playwright-reader | database.ts adds the github port; Reader target and session adapters are unchanged. |
| features/qa-stage-runs | database/schema/server changes are GitHub-only; QaRunStage and stage event forwarding are unchanged. |
| features/releases | schema/database/server/protocol additions do not change release scheduling or gate selection; the earlier CMD constant is an installer contract. |
| features/task-autopilot | schema/database additions are GitHub-only; task/QA repositories and autopilot contracts are unchanged. |
| features/task-preparation | schema/database/server additions are GitHub-only; preparation writers remain in Kanban. |
| image-retouch | server.ts adds separate GitHub service wiring; protocol.ts adds unrelated paths; retouch admission/history reads are unchanged. |
| llm | server.ts and protocol.ts additions do not change model dispatch, MCP assembly or runner authority. |
| projects | schema/database add github_projects and db.github; GithubService checks isProjectOwner and canUseAgent. Added binding/deletion/access semantics. |
| shared | github.ts and barrel exports add GitHub models/RPC/wire envelopes; agentProtocol.ts extends unions. Prior agentInstall.ts selects CMD and the barrel resolves BrowserWindowStatus. Added both contract notes. |
| stt-runner | server.ts adds only GitHub service construction/injection; STT client/session/config and Compose are unchanged. |
| tts-runner | server.ts adds only GitHub service construction/injection; TTS client/session/config and Compose are unchanged. |
| ui | server/protocol/db additions expose GitHub backend settings; no UI artifact/source change. Added the metadata-versus-internal-credential distinction. |

Topics without changed domain behavior keep their existing prose and receive
freshness markers only after this comparison. Topics with new GitHub descriptions
also track the corresponding service/contract paths in areas.

## Validation

After reconciliation, npm run kb:index, npm run kb:check -- --strict and
git diff --check pass (exit 0). Repeat the strict check after commit.
The supervisor owns the full workflow rerun. No runtime source, credentials,
gate selection, tests or dependency installation are changed by this repair.

