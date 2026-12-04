---
title: make-stand-window-recovery
date: 2026-12-01
machine: alexeys-macbook-air-tailae39a6-ts-net
author: alexeyrozhnov
---

# make-stand-window-recovery

## Changes

Added authorized Make window status/close RPCs and persisted window intent in Reader model targets.

## Verified findings

Reader previously started sessions without the Make window intent; a runner restart lost headed mode.
The paired Reader implementation probes readiness and performs one recovery per command.

## Documentation

- docs/kb/features/make-browser.md

## Owner gate KB reconciliation

Reviewed the task diff at `9613229e` and earlier unacknowledged area changes
before refreshing the affected topics. Existing ownership sections already
describe the Kanban repository extraction. The review did not change runtime
code, tests, area masks or freshness rules.

| Topics | Source evidence and result |
| --- | --- |
| protocol, features/playwright-reader | `makeBridge/coreRpc.ts`, `localCore.ts`, `playwrightReaderBridge/localCore.ts` and their authority/target tests: document status/close validation and authorized window intent. |
| architecture, server-internals | `server.ts` wiring and `turns.ts`: distinguish saved roles, live status and Reader execution; include Console among the Shared modes. |
| data-auth, ui | `db/repos/chat.ts`, `db/schema.ts`, `db/database.ts`, `routes/rest.ts` and Shared protocol: document active branches, parent links, queue/system-note handling and `chat.history`. Window operations retain owner checks. |
| llm, features/kanban-assistant | `turns.ts`, context snapshot and Shared context gating: effective tool configuration filters local/external MCP; separate Make windows retain Reader routing. Existing Required-mode descriptions remain applicable. |
| features/kb-usage | `packages/knowledge/src/mcp.ts` rejects disabled tools before telemetry; `db/repos/kbHit.ts` was removed with Kanban workflow writers. Correct the obsolete implementation map. |
| agent-api-access, clients, features/llm-runners | Net `server.ts` changes add Make window/research/lease wiring, context-snapshot inputs and chat-history publication. API-token admission, client packaging and the LLM transport are unchanged; `config.ts`, `session.ts` and `llm/` have no net changes since their reviewed marker. |
| features/ci-runner, features/manual-qa, features/qa-stage-runs, features/task-preparation | Existing boundary sections match the extracted Kanban workflows and test-only seed writers. Shared schema additions concern chat branches; Make window wiring does not add Core workflow execution. |
| features/merge-runner, features/releases | Core continues to proxy Kanban workflows. Turn/context changes and chat branch persistence do not change merge orchestration. Existing release sections already describe development/release test separation and immutable owner pins. |
| deploy, stt-runner, tts-runner | Compared Dockerfile, Compose, server/config/session and affected-check scripts: Compose changes only Make/Reader image pins, with no voice configuration or lifecycle change. Document the paired recovery rollout. |
| image-retouch | Retouch still checks owned conversation attachments through `historyFiles` and calls the owner implementation; window wiring and branch metadata do not change its admission contract. |
| testing-operations | Existing planner/build descriptions still match the reviewed scripts; add the Core window authority and Reader target regression locations and the local acceptance boundary. |

Nine other stale topics are outside the feature's source areas and retain their
original review markers; the workflow's existing scoped check handles those
pre-existing warnings.

## Validation

Colocated authority and Reader target tests cover ownership and RPC behavior. Paired Make and Reader releases are required.

For the documentation repair, `npm run kb:index` and `git diff --check`
passed. The workflow's scoped strict KB check against
`dec40f6b5700988d01ac74ba5245b046c2c83019` passed: all nine remaining
warnings satisfy the unchanged metadata/areas and pre-existing history checks.
Unscoped `npm run kb:check -- --strict` still reports those nine topics.
Runtime tests and the full owner gate are left to the workflow; this repair
changes only documentation.
