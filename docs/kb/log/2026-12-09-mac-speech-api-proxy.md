---
title: speech-api-proxy
date: 2026-12-09
machine: mac
author: sislex
---

# speech-api-proxy

## Strict KB gate reconciliation

Reviewed each reported topic's areas against its checked revision and committed
HEAD `061306728`. The outstanding runtime diffs are speech proxy registration,
the additive Shared speech contract, client base-path preservation, minimal
speech configuration/discovery, and the earlier provider capability-list fix.
Unchanged subsystem sections retain their text; their broad area markers are
advanced only after comparing the corresponding diffs.

| Topic | Reviewed evidence and result |
|---|---|
| agent-api-access | `auth/modelTokens.ts`, Shared prefix, `server.ts`: documented speech scope and retained tenant binding. |
| architecture | `server.ts` registration diff: added Voice/Core proxy boundary; other compositions unchanged. |
| clients | `config.ts`, `server.ts`: remote speech configuration changes no client packaging. |
| conversation-groups | Only `protocol.ts` speech constants changed in its areas; group routes and persistence unchanged. |
| data-auth | `server.ts` plus `auth/modelTokens.ts`: corrected scope restriction and distinguished speech audit from model settlement. |
| features/ci-runner | `server.ts`, `protocol.ts`, Compose diff: speech registration/flag only; CI orchestration unchanged. |
| features/kanban-assistant | `server.ts`, `protocol.ts`: speech additions do not alter widget/MCP assembly. |
| features/kb-usage | Only speech/provider registration in `server.ts`; KB tracking and tools unchanged. |
| features/llm-runners | `config.ts`, `server.ts`, provider capability helpers: documented speech discovery alongside provider discovery. |
| features/make-browser | Only speech/provider registration in `server.ts`; browser selection and recovery unchanged. |
| features/manual-qa | `server.ts`, `protocol.ts`: QA contracts/proxy unchanged. |
| features/merge-runner | `server.ts`, `protocol.ts`: merge contracts/proxy unchanged. |
| features/qa-stage-runs | Only speech/provider registration in `server.ts`; QA event relay unchanged. |
| features/releases | `server.ts`, `protocol.ts`, Compose flag: release execution and image selection unchanged. |
| features/task-preparation | Only speech/provider registration in `server.ts`; preparation ownership/proxy unchanged. |
| image-retouch | `server.ts`, `protocol.ts`: speech additions do not alter attachment admission or retouch. |
| machines | Only speech constants in `protocol.ts`; Agent messages and machine authority unchanged. |
| protocol | `routes/modelProvider.ts`, `modelRunner.ts`, `speechRunner.ts`, tests and Shared constants: added speech transport and scope exception. |
| server-internals | All changed server files since checked revision: documented registration, authentication and capability filtering. |
| shared | Only `protocol.ts` speech constants/types added; documented limits and owner wire boundary. |
| stt-runner | `remoteClient.ts`, config/server/Compose: HTTP and WS preserve proxy prefix; deadlines unchanged. |
| testing-operations | `public-build.mjs`, its test and Compose: documented discovery/transport regression command and test limits. |
| tts-runner | `remoteTtsClient.ts`, config/server/Compose: all HTTP paths preserve proxy prefix; deadlines unchanged. |
| ui | `server.ts`, `protocol.ts`: speech consumer configuration changes no renderer artifact or browser frame shapes. |

## Changes

- Added opt-in Core speech HTTP/WebSocket proxy with models/full token authority,
  tariff checks, streaming transport, limits and content-free owner audit.
- Added healthy speech capabilities to model health and optional discovery in
  minimal dev/Docker startup, preserving explicit speech settings.
- Corrected speech clients to preserve a configured runner URL prefix.
- Added proxy and minimal-build coverage. `npm run gate:fast` passed (exit 0);
  the gate selected its full fallback because of the Compose environment change.

## Verified findings

- Existing speech clients resolved absolute runner paths from the host root,
  losing a Core proxy prefix.
- The pinned Identity authenticator recognizes models scope by the model API
  prefix. Core maps speech authentication to that equivalent authority and
  separately checks the original speech route's tariff.

## Updated topics

- docs/kb/stt-tts.md
- docs/kb/llm.md
- docs/kb/deploy.md
- deploy/public/README.md

## Remaining work

- None for this task.
