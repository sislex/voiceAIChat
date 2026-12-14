---
title: provider-proxy-kb-reconciliation
date: 2026-12-09
machine: mac
author: voicechat-ci
---

# provider-proxy-kb-reconciliation

## Repair

The project gate failed its strict KB freshness phase after 63ad2cbe2.
Reviewed every reported topic's areas and the intervening source diffs before
updating its checked marker. No implementation, test, gate rule or area mask changed.

## Evidence by topic

| Topic | Reviewed evidence and result |
| --- | --- |
| architecture.md | server.ts registration in 63ad2cbe2; document the raw provider boundary separately from /run. |
| clients.md | config.ts/server.ts since bfedf6512; document CLI provider base paths; no client artifact changed. |
| data-auth.md | auth/modelTokens.ts, billing/chatAccounting.ts and accountingStore.ts in 63ad2cbe2; document x-api-key normalization and raw usage settlement versus CLI receipts. |
| deploy.md | docker-compose.yml/config.ts in 63ad2cbe2; document URL, flag and separate concurrency configuration. |
| features/ci-runner.md | server.ts/Compose and runProcesses.ts since 27533774; provider registration, Kanban image pin and optional terminationGraceMs do not change Core CI stages; production grace remains 10000 ms. |
| features/kanban-assistant.md | server.ts since bfedf6512; only speech memory wiring and provider registration changed, not widget authority or turn assembly. |
| features/kb-usage.md | server.ts since bfedf6512; provider registration does not change KB injection or usage tracking. |
| features/llm-runners.md | remoteClient.ts/toolTransitClient.ts in 544ddd07a and 5b48c6bce, config.ts/server.ts in 63ad2cbe2; document heartbeat, bounded retry and separate raw adapter. |
| features/make-browser.md | server.ts since bfedf6512; no Make browser binding or turn assembly changes. |
| features/manual-qa.md | server.ts since bfedf6512; no QA contracts, schema or Kanban proxy changes. |
| features/merge-runner.md | server.ts since bfedf6512; no merge contracts, queues or owner boundary changes. |
| features/qa-stage-runs.md | server.ts since bfedf6512; no QA-stage contracts or bridge changes. |
| features/releases.md | Compose image pin e3bccd0c1 and provider configuration 63ad2cbe2; release manager and build/deploy/gate algorithms unchanged. |
| features/task-preparation.md | server.ts since bfedf6512; no readiness, preparation persistence or proxy changes. |
| image-retouch.md | server.ts since bfedf6512; retouch admission and attachment access unchanged. |
| protocol.md | routes/modelProvider.ts, providerUsage.ts, modelRunner.ts and tests in 63ad2cbe2; document provider methods, scope, errors and existing run status endpoint. |
| server-internals.md | server.ts and provider/accounting/auth changes in 63ad2cbe2; remove the obsolete claim that only run/cancel/health/models are registered. |
| stt-runner.md | 17c50b403 system/capabilities.ts and server.ts; document remote memory-threshold override. Provider settings and Kanban pin do not change the STT wire protocol. |
| stt-tts.md | 17c50b403 system/capabilities.ts and its tests; explicit overrides remain while default local thresholds do not apply remotely. |
| testing-operations.md | 3aa660f48 runProcesses.ts, chatSettings.test.ts and promiseAudit.test.ts plus existing gate totals; existing test optimization notes match code, update inventory for nine added provider cases. |
| tts-runner.md | 17c50b403 system/capabilities.ts and server.ts; document remote memory-threshold override; TTS health and token checks remain. |
| ui.md | server.ts since bfedf6512 and test-only DB changes 3aa660f48; document remote speech availability, no UI artifact or renderer protocol change. |

The broad shared areas explain why provider registration invalidated many topics
whose own feature behavior did not change. Their areas are preserved.

## Validation

- npm run kb:index: passed.
- npm run kb:check -- --strict: passed, all topics fresh and links/package coverage valid.
- npm run test:files -- apps/server/src/routes/modelRunner.test.ts apps/server/src/routes/providerUsage.test.ts apps/server/src/system/capabilities.test.ts apps/server/src/llm/toolTransitClient.test.ts: 4 files, 36 tests passed.
- Full project/release gates remain with the supervisor. This repair changes documentation only.

The KB touch CLI treats an existing directory name as a path: use the explicit
docs/kb/deploy.md argument rather than deploy, which resolves to the deploy directory.

