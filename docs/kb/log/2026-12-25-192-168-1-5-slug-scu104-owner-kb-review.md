---
title: SCU-104 Core owner KB reconciliation
date: 2026-12-25
machine: m6
author: sislex
---

# SCU-104 Core owner KB reconciliation

## Scope and evidence

The owner workflow reached its strict KB freshness check after the implementation
gate. Reviewed the stale topics against Core HEAD 1ca11cc1, using each topic's
checked revision and declared areas. The table records the changed source files;
unchanged paths in those areas retain their existing descriptions. Historical
Kanban/Reader/UI sections remain owner references, not claims about local code.

| Topic | Previous checked | Changed source reviewed |
| --- | --- | --- |
| admin-app.md | f08c46c1 | `apps/server/src/routes/lab.ts`, `packages/shared/src/lab.ts` |
| agent-api-access.md | cab8405eb | `apps/server/src/server.ts`, `packages/shared/src/protocol.ts` |
| architecture.md | 170f4a14 | `apps/server/src/llm/catalogSize.ts`, `apps/server/src/llm/sinks.ts`, `apps/server/src/server.ts`, `apps/server/src/session.ts`, `apps/server/src/turns.ts`, `package.json` |
| clients.md | cab8405eb | `apps/server/src/config.ts`, `apps/server/src/server.ts` |
| conventions.md | 53a418eae | `package.json` |
| conversation-groups.md | cab8405eb | `apps/server/src/db/database.ts`, `apps/server/src/db/repos/chat.ts`, `apps/server/src/db/schema.ts`, `apps/server/src/routes/rest.ts`, `packages/shared/src/protocol.ts`, `packages/shared/src/types.ts` |
| data-auth.md | cab8405eb | `apps/server/src/db/database.ts`, `apps/server/src/db/database.turnStageSnapshots.test.ts`, `apps/server/src/db/database.turnStages.test.ts`, `apps/server/src/db/ownership.test.ts`, `apps/server/src/db/ownership.ts`, `apps/server/src/db/repos/chat.ts`, `apps/server/src/db/schema.ts`, `apps/server/src/server.ts`, `packages/shared/src/types.ts`, `scripts/prod/snapshot-exclude.txt` |
| deploy.md | 310cd8af | `apps/server/src/config.ts`, `apps/server/src/kb/kbMcp.ts`, `apps/server/src/server.ts` |
| features/ci-runner.md | cab8405eb | `apps/server/src/db/database.ts`, `apps/server/src/db/schema.ts`, `apps/server/src/kb/kbMcp.ts`, `apps/server/src/mcp/remoteBashMcp.ts`, `apps/server/src/server.ts`, `packages/shared/src/protocol.ts` |
| features/feature-preview.md | 1cf68d4f6 | `apps/server/src/db/database.ts` |
| features/kanban-assistant.md | cab8405eb | `apps/server/src/db/database.ts`, `apps/server/src/db/schema.ts`, `apps/server/src/routes/rest.ts`, `apps/server/src/server.ts`, `apps/server/src/session.ts`, `apps/server/src/turns.ts`, `packages/shared/src/protocol.ts` |
| features/kb-usage.md | cab8405eb | `apps/server/src/db/database.ts`, `apps/server/src/db/schema.ts`, `apps/server/src/kb/kbMcp.ts`, `apps/server/src/operator/operatorMcp.ts`, `apps/server/src/server.ts`, `apps/server/src/turns.ts`, `packages/knowledge/src/mcp.ts` |
| features/llm-runners.md | cab8405eb | `apps/server/src/config.ts`, `apps/server/src/llm/catalogSize.ts`, `apps/server/src/llm/sinks.ts`, `apps/server/src/server.ts` |
| features/make-browser.md | cab8405eb | `apps/server/src/db/repos/chat.ts`, `apps/server/src/routes/rest.ts`, `apps/server/src/server.ts`, `apps/server/src/turns.ts` |
| features/manual-qa.md | cab8405eb | `apps/server/src/db/database.ts`, `apps/server/src/db/schema.ts`, `apps/server/src/server.ts`, `packages/shared/src/protocol.ts` |
| features/merge-runner.md | cab8405eb | `apps/server/src/db/database.ts`, `apps/server/src/db/schema.ts`, `apps/server/src/server.ts`, `apps/server/src/turns.ts`, `packages/shared/src/protocol.ts` |
| features/playwright-reader.md | 1cf68d4f6 | `apps/server/src/db/database.ts`, `apps/server/src/routes/rest.ts`, `packages/shared/src/ipc.ts`, `packages/shared/src/types.ts` |
| features/project-knowledge-base.md | 27191f2c | `apps/server/src/kb/kbMcp.ts`, `apps/server/src/kb/machineStands.ts`, `apps/server/src/kb/releaseMcp.ts`, `apps/server/src/kb/standAgent.test.ts`, `apps/server/src/kb/standAgent.ts`, `packages/knowledge/src/mcp.ts` |
| features/qa-stage-runs.md | cab8405eb | `apps/server/src/db/database.ts`, `apps/server/src/db/schema.ts`, `apps/server/src/server.ts` |
| features/releases.md | cab8405eb | `apps/server/src/db/database.ts`, `apps/server/src/db/schema.ts`, `apps/server/src/server.ts`, `packages/shared/src/protocol.ts` |
| features/task-autopilot.md | e6833e24d | `apps/server/src/db/database.ts`, `apps/server/src/db/schema.ts` |
| features/task-preparation.md | cab8405eb | `apps/server/src/db/database.ts`, `apps/server/src/db/schema.ts`, `apps/server/src/server.ts` |
| image-retouch.md | cab8405eb | `apps/server/src/db/repos/chat.ts`, `apps/server/src/server.ts`, `packages/shared/src/protocol.ts`, `packages/shared/src/types.ts` |
| machines.md | cab8405eb | `apps/server/src/db/database.ts`, `apps/server/src/db/repos/chat.ts`, `apps/server/src/db/schema.ts`, `apps/server/src/mcp/consoleMcp.ts`, `apps/server/src/mcp/historyMcp.ts`, `apps/server/src/mcp/remoteBashMcp.ts`, `apps/server/src/mcp/remoteMediaMcp.ts`, `apps/server/src/mcp/remoteScreenMcp.ts`, `apps/server/src/mcp/webMcp.ts`, `apps/server/src/routes/rest.ts`, `apps/server/src/turns.ts`, `packages/shared/src/protocol.ts` |
| projects.md | 1cf68d4f6 | `apps/server/src/db/database.ts`, `apps/server/src/db/schema.ts`, `apps/server/src/routes/rest.ts`, `apps/server/src/turns.ts`, `packages/shared/src/ipc.ts`, `packages/shared/src/prompt.ts`, `packages/shared/src/types.ts` |
| protocol.md | 14a6fcfb1 | `apps/server/src/routes/lab.test.ts`, `apps/server/src/routes/lab.ts`, `apps/server/src/routes/labBudget.test.ts`, `apps/server/src/routes/rest.dispatchRecheck.test.ts`, `apps/server/src/routes/rest.ts`, `apps/server/src/routes/rest.turnStageSnapshots.test.ts`, `apps/server/src/routes/rest.turnStages.test.ts`, `apps/server/src/routes/sharedModes.test.ts`, `apps/server/src/routes/sharedModes.ts`, `apps/server/src/routes/stageReplay.test.ts`, `apps/server/src/routes/studioBuiltinItems.test.ts`, `apps/server/src/routes/studioBuiltinItems.ts`, `apps/server/src/routes/studioRuns.ts`, `apps/server/src/routes/studioUsage.test.ts`, `apps/server/src/routes/studioUsage.ts`, `packages/shared/src/index.ts`, `packages/shared/src/protocol.ts` |
| server-internals.md | f5301fcb1 | `apps/server/src/db/ownership.test.ts`, `apps/server/src/db/ownership.ts`, `apps/server/src/db/repos/chat.ts`, `apps/server/src/db/schema.ts`, `apps/server/src/kb/kbMcp.ts`, `apps/server/src/kb/machineStands.ts`, `apps/server/src/kb/releaseMcp.ts`, `apps/server/src/lab/estimate.test.ts`, `apps/server/src/lab/estimate.ts`, `apps/server/src/llm/catalogSize.ts`, `apps/server/src/makeFlow.ts`, `apps/server/src/mcp/consoleMcp.ts`, `apps/server/src/mcp/historyMcp.ts`, `apps/server/src/mcp/remoteBashMcp.ts`, `apps/server/src/mcp/remoteMediaMcp.ts`, `apps/server/src/mcp/remoteScreenMcp.ts`, `apps/server/src/mcp/webMcp.ts`, `apps/server/src/operator/operatorInstructions.ts`, `apps/server/src/operator/operatorMcp.ts`, `apps/server/src/prompt/builtinItems.test.ts`, `apps/server/src/prompt/builtinItems.ts`, `apps/server/src/prompt/builtinRegistry.ts`, `apps/server/src/prompt/builtinTools.ts`, `apps/server/src/prompt/capabilitySource.ts`, `apps/server/src/prompt/chatInstructionFilter.ts`, `apps/server/src/prompt/contextBlocks.ts`, `apps/server/src/prompt/dispatcher.ts`, `apps/server/src/routes/lab.ts`, `apps/server/src/routes/labBudget.test.ts`, `apps/server/src/routes/rest.ts`, `apps/server/src/routes/studioBuiltinItems.test.ts`, `apps/server/src/routes/studioBuiltinItems.ts`, `apps/server/src/server.ts`, `apps/server/src/studioUsage.ts`, `apps/server/src/studioUsageDaily.ts`, `apps/server/src/turnSnapshots.test.ts`, `apps/server/src/turnSnapshots.ts`, `apps/server/src/turnStages.ts`, `apps/server/src/turns.ts`, `packages/knowledge/src/mcp.ts` |
| shared.md | 14a6fcfb1 | `packages/shared/src/blockOrder.ts`, `packages/shared/src/builtinItems.ts`, `packages/shared/src/capabilities.ts`, `packages/shared/src/dispatchDecision.ts`, `packages/shared/src/index.ts`, `packages/shared/src/lab.comparison.test.ts`, `packages/shared/src/lab.test.ts`, `packages/shared/src/lab.ts`, `packages/shared/src/prompt.test.ts`, `packages/shared/src/prompt.ts`, `packages/shared/src/protocol.ts`, `packages/shared/src/sharedModes.ts`, `packages/shared/src/studioUsage.ts`, `packages/shared/src/turnSnapshot.ts`, `packages/shared/src/turnStageSnapshot.ts`, `packages/shared/src/turnStages.ts`, `packages/shared/src/types.ts` |
| stt-runner.md | cab8405eb | `apps/server/src/config.ts`, `apps/server/src/server.ts`, `apps/server/src/session.ts` |
| stt-tts.md | c4b1ae94a | `apps/server/src/auth/modelTokens.ts`, `apps/server/src/tts/client/remoteTtsClient.ts`, `apps/server/src/tts/client/types.ts`, `apps/server/src/tts/splitSpeechLanguages.test.ts`, `apps/server/src/tts/splitSpeechLanguages.ts`, `apps/server/src/tts/ttsSession.ahead.test.ts`, `apps/server/src/tts/ttsSession.test.ts`, `apps/server/src/tts/ttsSession.ts`, `scripts/public-build.mjs` |
| testing-operations.md | 25e3a13b | `apps/server/src/mcp/webMcp.ts`, `package-lock.json`, `packages/shared/src/types.ts`, `scripts/prod/snapshot-exclude.txt`, `scripts/prod/watchdog.sh`, `scripts/prod/watchdog.test.mjs` |
| tts-runner.md | cab8405eb | `apps/server/src/config.ts`, `apps/server/src/server.ts`, `apps/server/src/session.ts` |
| ui.md | cab8405eb | `apps/server/src/db/database.ts`, `apps/server/src/db/repos/chat.ts`, `apps/server/src/routes/rest.ts`, `apps/server/src/server.ts`, `apps/server/src/turns.ts`, `packages/shared/src/protocol.ts`, `packages/shared/src/types.ts` |

## Reconciled behavior

- Protocol, Shared, data/auth and server internals now describe built-in text
  contracts, administrator writes, per-attempt loading and persistent history.
  builtin_revisions remains in production snapshots; diagnostic blobs do not.
- Administration describes budget validation, import/replay, claim checks and
  comparison. Total laboratory cost includes priced errors and repeated attempts.
- Core-owned MCP descriptions use a text resolver while schemas and handlers keep
  their enforcement. KB usage telemetry remains independent of Studio usage.
- Source review covers snapshot retention, ownership, replay and source diffs;
  aggregate usage can retain coverage after snapshot payload expiry.
- Project/Reader notes record shared-mode context and the removed make:commentAdd
  IPC member. Kanban workflow writers, client distribution, retouch admission,
  release deployment and STT transport did not change in their reviewed paths.
- Speech docs now describe bounded parallel synthesis with FIFO delivery,
  compressed audio, mixed-script splitting and speech WebSocket token transport.
- Testing docs describe the watchdog's stable-container check and bounded
  voicechat-only recovery. Core UI is pinned to 1.5.149.

## Verification boundary

This repair changes documentation only. Source regression checks from the preceding
repair passed all 17 tests with:
`npm run test:files -- apps/server/src/db/ownership.test.ts apps/server/src/prompt/builtinItems.test.ts apps/server/src/routes/studioBuiltinItems.test.ts`.

The complete owner workflow, package typecheck, lint and build are left to the
supervisor per the repair instructions. Source review is not a production or
browser test. KB markers are updated only after the above review with
`node scripts/kb.mjs touch` for all 33 listed topics.

Checks in this repair:
- `npm run kb:index` regenerated the index successfully.
- `npm run kb:check -- --strict` passed: all topics fresh; links and package coverage valid.
- `git diff --check` passed.
