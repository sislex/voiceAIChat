---
title: make-window-merge-reconciliation
date: 2026-12-01
machine: alexeys-macbook-air-tailae39a6-ts-net
author: alexeyrozhnov
---

# make-window-merge-reconciliation

## Reviewed snapshot

Reviewed merge `a8b37746f5c92495ffa4de15d1490201f222d639` against `origin/dev`
and against the topics' existing `bcf33d616` / `d09aad7a` markers. The latter
net runtime delta is limited to Make/Reader bridges and server wiring, plus
storage-path rebasing in chat/environments and its machines-route regression.
The rebasing preserves path semantics while avoiding Postgres substr integer
typing. No runtime files were edited in this documentation pass.

## Per-topic reconciliation evidence

| Topics | Reviewed source delta and conclusion |
| --- | --- |
| agent-api-access | server.ts window callbacks; protocol and API-token tests unchanged since marker, token admission unchanged. |
| architecture | server.ts and playwrightReaderBridge changes preserve the documented Core/owner boundary. |
| clients | server.ts window start now requires ready; config and client artifact scripts unchanged. |
| data-auth | makeBridge/localCore.ts owner/kind checks, binding guard and prior Reader validation; requestAuthority.ts exact-request grant; storage rebasing does not alter ACLs. |
| deploy | server.ts requires paired owner recovery support; no config, Compose, Dockerfile or release-pin delta since marker. Installed archive manifests inspected. |
| features/ci-runner | server.ts window delta leaves Kanban workflow ports, shared schemas and execution ownership unchanged. |
| features/kanban-assistant | server.ts window callbacks do not change Kanban; turns.ts has no delta since marker. |
| features/kb-usage | no knowledge/MCP/telemetry delta since marker; server wiring is window-only. |
| features/llm-runners | server.ts window delta does not change remote LLM clients, contracts or transport; those paths unchanged. |
| features/manual-qa | QA schemas, repositories and Kanban bridge unchanged; server delta is Make/Reader-only. |
| features/merge-runner | Kanban bridge, merge contracts and turns.ts unchanged; no merge orchestration added to Core. |
| features/playwright-reader | localCore.ts authorized window target and readerEngine.test.ts; installed owner module.ts and routes.ts establish the release limitation. |
| features/qa-stage-runs | QA contracts/repositories and Kanban ports unchanged; Make callbacks do not execute QA stages. |
| features/releases | release scripts, pins and contracts unchanged; the Core patch does not publish an owner frontend. |
| features/task-preparation | task contracts/repositories and Kanban bridge unchanged; server window delta unrelated to preparation execution. |
| image-retouch | server.ts changes do not touch retouch admission, attachments or owner dispatch. |
| llm | no turns.ts delta; saved Reader routing receives window intent through the changed Core target. |
| protocol | coreRpc.ts tuple/schema validation and error codes; localCore.ts status/close distinctions. |
| server-internals | server.ts ready-only binding, non-starting status, tolerant stop and authenticated stands lookup match existing description. |
| stt-runner | server.ts changes are confined to Make/Reader; voice configuration and lifecycle unchanged. |
| testing-operations | coreRpc.test.ts and readerEngine.test.ts inspected; scripts, test configs and deployment files unchanged since marker. |
| tts-runner | server.ts changes are confined to Make/Reader; TTS configuration and lifecycle unchanged. |
| ui | status/role distinction documented; owner UI behavior is not established by Core wiring. |
| features/make-browser | server.ts, makeBridge and Reader target establish the lifecycle boundary and failures. |

## Lookup gaps and release boundary

Expanded the existing UI section with the `editor-preview-ui` entry and the
existing Reader section with `shared-service`, with cross-links from make-browser.
Confirmed the Core status probe, authorized URL, failure code and binding order.
Installed Make 1.8.33 (`d36540d7`) has no make_stand_window match; Reader 1.2.8
(`f70c70d5`) starts before each action, has no one-retry loop and no GET session
status route. Their release-source manifests and shipped source were inspected.
The paired Reader repository exists outside the permitted read root; remote:read
refused access. Its implementation and Make UI refresh remain unverified here;
no retry/UI claim was added as a confirmed deployed behavior. Follow-up owner
verification is still needed for those parts of the two gaps.

## Validation

All 24 reviewed topics were touched at the merge SHA. `npm run kb:index`,
`npm run kb:check -- --strict` and `git diff --check` passed: all topics are
fresh, and link/package coverage checks pass. No runtime tests or manual Chrome
restart acceptance were performed in this documentation-only pass. No commit
or push was made.
