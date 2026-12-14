---
title: browser-window-kb-reconciliation
date: 2026-12-01
machine: alexeys-macbook-air-tailae39a6-ts-net
author: voicechat-ci
---

# browser-window-kb-reconciliation

## Scope

Reconciled the 31 stale topics reported by the SISL-886 project gate against current Core code and changes since their checked markers. Reviewed each topic's areas and the relevant integration boundaries; historical owner-repository implementation descriptions remain historical, not a claim of re-verifying those repositories. No gate, area mask, or runtime behavior was changed in this repair.

## Verification map

Source paths below are relative to apps/server/src unless otherwise qualified. The feature implementation is at bcf33d616 and its ancestors.

| Topic | Code evidence | Result |
| --- | --- | --- |
| agent-api-access.md | auth/modelTokens.ts; routes/modelRunner.ts | Model-scoped tokens remain confined to the model API prefix. Optional transit additionally requires the token grant. |
| architecture.md | server.ts; turns.ts; makeBridge/windowPreparation.ts | Core orchestrates preparation; Agent installs. Tool transit is the conditional exception to tool-free consumer mode. |
| clients.md | server.ts; turns.ts; scripts/stand.mjs | REST preparation adds 202/status frames without a UI package release. Portable launcher still opts into text-only mode. |
| conventions.md | package.json; scripts/affected-check.mjs | Reviewed package script/pin delta: public launcher commands and vendor updates; task gate conventions are unchanged. |
| conversation-groups.md | db/repos/chat.ts; db/schema.ts | Membership, archived_at filtering and owner scoping remain in ChatRepo; new storage and window behavior does not alter group semantics. |
| data-auth.md | db/database.ts; db/schema.ts; db/repos/chat.ts; auth/modelTokens.ts | Reviewed transaction initialization retry, uploads/token-grant schema and authenticated owner scoping. Window status is owner-scoped. |
| deploy.md | Caddyfile; docker-compose.yml; apps/server/src/config.ts | Core receives browser start/status/delete paths and headed runner release configuration; relay is internal. |
| features/ci-runner.md | kanbanBridge/proxy.ts; kanbanBridge/remote.ts; server.ts | CI API remains an owner proxy; browser preparation introduces no local CI workflow implementation. |
| features/feature-preview.md | makeBridge/openStandWindow.ts; server.ts | Stand windows use shared preparation and upstream routing; Make RPC awaits preparation while REST can return 202. |
| features/kanban-assistant.md | turns.ts; kanbanBridge/proxy.ts | Workspace context/tool assembly follows modelApiNoTools; delegated kanban route ownership remains unchanged. |
| features/kb-usage.md | turns.ts; packages/knowledge/src/autoContext.ts; packages/knowledge/src/scoped.ts | Auto context is lexical-only. Explicit search retains reranking; workspace KB eligibility follows effective tool mode. |
| features/llm-runners.md | routes/modelRunner.ts; llm/toolTransit.ts; turns.ts | Default tool-free API requests can opt into authorized consumer-side tool transit. |
| features/manual-qa.md | kanbanBridge/proxy.ts; kanbanBridge/remote.ts; db/repos/qa.ts | QA transport/events remain owned by Kanban; Core QA repo is an empty compatibility boundary. |
| features/merge-runner.md | kanbanBridge/proxy.ts; kanbanBridge/remote.ts | Merge API remains delegated through the Kanban bridge; no local merge runner was added. |
| features/playwright-reader.md | server.ts; makeBridge/machineWindowRunner.ts; playwrightReaderBridge/remote.integration.test.ts | Reviewed embedded, loopback and remote Reader interception. Headed upstream retains the existing server-runner URL. |
| features/project-knowledge-base.md | packages/knowledge/src/autoContext.ts; packages/knowledge/src/scoped.ts; packages/knowledge/src/service.ts | Automatic retrieval propagates lexicalOnly and skips reranking; visibility and explicit-search defaults remain intact. |
| features/qa-stage-runs.md | kanbanBridge/remote.ts; kanbanBridge/proxy.ts | QA-stage subscriptions and proxy remain the Core integration boundary. |
| features/releases.md | kanbanBridge/remote.ts; kanbanBridge/proxy.ts; docker-compose.yml | Release subscriptions/proxy remain owner-controlled; Compose changes concern service pins and browser-window configuration. |
| features/task-autopilot.md | kanbanBridge/proxy.ts; kanbanBridge/remote.ts; db/database.ts | Current task workflow remains delegated. DB initialization retry does not introduce a Core autopilot engine. |
| features/task-preparation.md | kanbanBridge/remote.ts; kanbanBridge/proxy.ts | Preparation-run events and routes remain owner-provided; browser preparation is a separate Core lifecycle. |
| image-retouch.md | server.ts; imageStudioBridge/remote.ts | Image Studio processing remains the owner boundary; headed windows do not change attachment or retouch transport. |
| llm.md | turns.ts; routes/modelRunner.ts; server.ts | Verified transit availability guard and stopped-outcome polling; corrected contradictory tool-free and cost-pending prose. |
| machines.md | agents/registry.ts; machinesBridge/httpMachines.ts; routes/agents.ts; db/repos/projects.ts | Ensure correlation, disconnect and timeout handling verified. Existing storage move documentation agrees with reference rebasing. |
| projects.md | turns.ts; db/repos/projects.ts; db/repos/environments.ts | Effective workspace context follows tool availability; storage reassignment rebases references without moving physical files. |
| protocol.md | packages/shared/src/protocol.ts; browserWindow.ts | Verified encoded status URL and server-only frame registration; existing conversation configuration and queue contracts retained. |
| server-internals.md | server.ts; makeBridge/windowPreparation.ts; makeBridge/openStandWindow.ts | Verified dependency composition, status authorization, pending-open cancellation and REST/RPC lifecycle distinction. |
| shared.md | packages/shared/src/index.ts; browserWindow.ts; protocol.ts | Preparation/status types are exported and integrated into REST and WS registries. |
| stt-runner.md | server.ts; config.ts; docker-compose.yml | Remote STT remains injected; reviewed shared config/Compose changes without changes to STT transport. |
| testing-operations.md | makeBridge/windowPreparation.test.ts; agents/browserWindowProtocol.test.ts; playwrightReaderBridge/remote.integration.test.ts; package.json | Documented focused lifecycle suites and their mocked-desktop limit. Existing task gate entry points retained. |
| tts-runner.md | server.ts; config.ts; docker-compose.yml | Remote TTS remains injected; shared browser/model configuration changes do not alter voice transport. |
| ui.md | packages/shared/src/protocol.ts; turns.ts; scripts/stand.mjs | New server status frame is available without a Core UI release; portable text-only warning still applies to launcher defaults. |

## Documentation corrections

Added cross-topic links and contracts for browser-window preparation; corrected blanket claims that model API always disables workspace tools; documented lexical-only automatic KB context and clarified stopped-cost reconciliation. Also reconciled the same workspace-mode wording in features/make-browser.md.

## Validation

`npm run kb:index`, `npm run kb:check -- --strict` and `git diff --check` passed after updating checked markers. Strict validation reports all topics fresh and links/package coverage valid. The supervisor reruns the full project gate; this repair changes documentation only, so no runtime test or typecheck was repeated.

