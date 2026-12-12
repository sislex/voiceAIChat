---
title: codex-kb-gate-repair
date: 2026-12-12
machine: mac
author: voicechat-ci
---

# codex-kb-gate-repair

## Repair

The implementation gate passed; the subsequent scoped strict KB check rejected
twenty topics whose shared areas include the Codex change. Read their metadata
and relevant current-boundary sections, compared the affected implementation with
their checked revisions, then used the configured KB CLI to touch each topic.
No gate configuration or runtime implementation was changed.

## Per-topic evidence

| Topic | Reviewed implementation and conclusion |
| --- | --- |
| conversation-groups | types.ts, schema.ts, database.ts and ChatRepo: price changes do not alter membership/archive transactions; the earlier lastMessagePreview addition is derived from published messages. |
| data-auth | schema.ts and database.ts: new Standard seeds and guarded GPT-5.6 Sol migration; replaced the obsolete September Sol rate and documented override preservation. |
| features/ci-runner | ci.ts ciModelKnown consumes CODEX_MODELS; schema/database changes only add prices and chat queue preferences. Added the catalog contract note. Compose differences are owner image pins, not local CI execution changes. |
| features/feature-preview | Diff from a2e03f5c across its areas only changes database.ts/schema.ts; no preview manager, registry, Compose fixture or Dockerfile changes. |
| features/kanban-assistant | turns.ts queue/user-input changes and model fallback do not modify widget context/tool authority; Kanban bridge and widget contracts are unchanged. |
| features/kb-usage | turns.ts queue changes do not change KB injection or telemetry; KB/Knowledge modules and repositories are unchanged. |
| features/manual-qa | schema/database additions concern model_prices and conversation_queue_preferences; QA contracts, readers and Kanban bridge are unchanged. |
| features/merge-runner | Same schema changes plus chat queue control; merge contracts and bridge are unchanged, execution remains external. |
| features/playwright-reader | Diff from 197b55cf5 leaves browser/Reader bridge, browserShots and IPC unchanged; shared catalog and unrelated chat history changes do not change Reader control. |
| features/qa-stage-runs | QA contracts/repositories and bridge unchanged; no QA table or stage discriminator changes. |
| features/releases | Diff from c72307956 leaves release contracts/scripts unchanged; Compose changes are image pins, and schema additions concern chat/model prices. |
| features/task-autopilot | Diff from a2e03f5c changes only shared database/schema areas, not task/QA readers or Kanban boundary. |
| features/task-preparation | Task/QA/IPC contracts and bridge unchanged; schema additions do not affect preparation persistence. |
| image-retouch | Shared catalog, chat preview/deletion and queue changes do not change retouch admission/historyFiles or attachment authority. |
| machines | Registry, MCP, machine services and transport contracts unchanged; shared DB/chat queue changes do not alter machine authorization. |
| projects | Project/task contracts and bridge unchanged; shared model catalog and ordinary conversation history changes do not move workflow execution into Core. |
| protocol | REST delete now publishes the remaining sanitized history; ChatRepo deletes the selected published row and history suffix rather than reparenting children. Corrected that outdated statement. |
| server-internals | Reviewed chatModelPolicy and database startup; documented stale allowlist warning/skip, closed empty policy and guarded migration. |
| shared | Reviewed types, llmAccess, contextUsage and pricing; replaced obsolete role-based access claim with deny-list/catalog behavior and current model/context contract. |
| ui | Shared catalog changed; Core UI remains separately published. Added consumer/artifact boundary note. |

The earlier area changes also include queue preferences/user-input gates already
documented in data-auth/shared/server-internals, and additive Codex item.started
telemetry in codexStream.ts. No new execution behavior was inferred from owner
image hashes.

## Validation

- `npm run test:files -- apps/server/src/kb/taskInjection.test.ts packages/shared/src/roles.test.ts packages/shared/src/pricing.test.ts apps/server/src/chatModelPolicy.test.ts`: exit 0, 65 tests passed.
- `npm run kb:index`: exit 0.
- `npm run kb:check -- --strict`: only nine pre-existing topics remain, no affected-topic, broken-link or missing-package-instruction errors.
- For every remaining topic, both `git diff --exit-code origin/dev...HEAD -- <areas>` and `git diff --exit-code origin/dev -- <areas>` returned 0. Their metadata is unchanged. The supplied workflow's scoped strict check exempts these unchanged baseline warnings.
- Remaining topics: agent-api-access, architecture, clients, conventions, features/llm-runners, features/make-browser, stt-runner, testing-operations, tts-runner.
- Full workflow rerun belongs to the supervisor; no full gate was invoked in this repair.
