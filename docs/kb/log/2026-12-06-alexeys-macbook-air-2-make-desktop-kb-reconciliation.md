---
title: make-desktop-kb-reconciliation
date: 2026-12-06
machine: alexeys-macbook-air-2
author: voicechat-ci
---

# make-desktop-kb-reconciliation

## Repair and evidence

The workflow's strict KB check rejected stale area markers after 7c68c494e.
Reviewed each listed topic's frontmatter and relevant behavior against its area
history. The Make Desktop diff only adds route registration/options in server.ts,
three REST helpers, the new Shared type/export, and the isolated release adapter.
No application implementation or gate policy is changed by this repair.

## Per-topic reconciliation

| Topic | Reviewed evidence and result |
| --- | --- |
| agent-api-access | server.ts/protocol.ts additions; existing token scope and auth guard remain in force. |
| architecture | server.ts distribution adapter; github/service.ts Pages workflow status/dispatch and actions permission; package.json owner pins. Added distribution and Pages boundary notes. |
| conventions | ff412ec22 and 87cee1ebd only replace owner package URLs in package.json; scripts and TS options unchanged. |
| conversation-groups | protocol.ts gains only Make Desktop helpers; group routes, membership and persistence unchanged. |
| data-auth | server.ts registration preserves auth; github/service.ts includes actions:write. Corrected permission enumeration. |
| features/ci-runner | server.ts/protocol.ts additions and two Make Compose image pins; CI transport/stages unchanged. |
| features/kanban-assistant | server.ts/protocol.ts additions; tool assembly, widget contracts and Kanban bridge unchanged. |
| features/kb-usage | server.ts registration only; KB usage tracking and delivery paths unchanged. |
| features/llm-runners | server.ts registration only; runner configuration/transport unchanged. |
| features/make-browser | server.ts registration only; browser binding, window lifecycle and turn routing unchanged. |
| features/manual-qa | server.ts/protocol.ts additions; QA contracts, database and owner boundary unchanged. |
| features/merge-runner | server.ts/protocol.ts additions; merge contracts and bridge unchanged. |
| features/qa-stage-runs | server.ts registration only; stage frames, tables and bridge unchanged. |
| features/releases | desktop route helpers/registration and Make Compose image pins; Core release planner/manager boundary unchanged. |
| features/task-preparation | server.ts registration only; preparation contracts and bridge unchanged. |
| image-retouch | server.ts/protocol.ts additions; retouch admission/storage handling unchanged. |
| llm | server.ts/protocol.ts additions; model prefix, scope, billing and request/frame contracts unchanged. |
| machines | protocol.ts gains desktop HTTP helpers only; agent wire protocol, authorization and lifecycle unchanged. |
| protocol | routes/makeDesktop.ts, shared/makeDesktop.ts and protocol.ts establish the new API; added exact paths, response and errors. Existing Pages dispatch is already documented; completed permission enumeration. |
| server-internals | routes/makeDesktop.ts cache, stream, redirect and auth checks plus BuildOptions injection; added adapter notes. Pages dispatch in 5277e7d0f agrees with the linked protocol topic. |
| shared | makeDesktop.ts/index.ts/protocol.ts add the pure release contract and helpers; added type ownership notes. |
| stt-runner | server.ts addition and Make-only Compose image pins; STT client, session, URLs and voice service wiring unchanged. |
| testing-operations | package-lock changes only pinned Core UI/Make versions, URLs and integrities; Compose only changes Make image. Runner settings and gate scripts unchanged. |
| tts-runner | server.ts addition and Make-only Compose image pins; TTS client, session, URLs and voice service wiring unchanged. |
| ui | server.ts/protocol.ts additions; renderer code and published UI artifact untouched by 7c68c494e. |

Older area changes reviewed: d2810e068 and 5277e7d0f implement workflow-built
Pages status and dispatch; ff412ec22 pins Core UI 1.5.73; 87cee1ebd pins Make
1.8.35 and contracts; 94e52fade/0301de092 replace only the Make Compose image.
No owner runtime behavior is inferred from artifact hashes.

## Validation scope

Run strict KB validation after regenerating the index and again after commit.
The focused Make Desktop route regression verifies the documented API.
Full workflow/project gates remain the supervisor's responsibility.
