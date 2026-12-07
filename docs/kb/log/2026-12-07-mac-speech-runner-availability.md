---
title: speech-runner-availability
date: 2026-12-07
machine: mac
author: sislex
---

# speech-runner-availability

## Changes

Added TTS health polling, three-second speech transport deadlines, public retryable outage metadata, and recovery/model regression tests.

## Verified findings

TTS previously had no HTTP deadline or health probe. STT transport errors were reduced to message-only public events. Both paths now preserve outage metadata.

## Knowledge topic

- docs/kb/stt-tts.md#доступность-функций

## Strict freshness repair

The strict check reported 27 topics after the speech commit. Each topic's
frontmatter and tracked area diff from its previous checked marker to
197b55cf5 were reviewed. Shared composition files account for the broad impact;
no freshness rules or area lists were weakened.

| Topic | Previous marker | Changed area files reviewed | Reconciliation |
|---|---|---|---|
| agent-api-access.md | `7c68c494e` | `apps/server/src/server.ts`, `packages/shared/src/protocol.ts` | Reviewed area diff: changes are confined to speech capability/session/error fields. This topic's domain contract and implementation remain unchanged. |
| architecture.md | `7c68c494e` | `apps/server/src/server.ts`, `apps/server/src/session.ts`, `package.json` | Speech availability is owned by Core; Make archive pins changed, not the ownership boundary. |
| clients.md | `0301de092` | `apps/server/src/server.ts` | Reviewed area diff: changes are confined to speech capability/session/error fields. This topic's domain contract and implementation remain unchanged. |
| conventions.md | `7c68c494e` | `package.json` | Only Make dependency archive pins changed; gate commands and TypeScript configuration are unchanged. |
| conversation-groups.md | `7c68c494e` | `packages/shared/src/protocol.ts` | Reviewed area diff: changes are confined to speech capability/session/error fields. This topic's domain contract and implementation remain unchanged. |
| data-auth.md | `7c68c494e` | `apps/server/src/server.ts`, `packages/component-runtime/src/index.ts` | Component Runtime additionally exports protectWindowsDirectory; existing Windows credential storage section already describes the implementation. Speech tariff diagnostics remain separate from transport outages. |
| deploy.md | `0fae096b` | `apps/server/src/server.ts` | Reviewed area diff: changes are confined to speech capability/session/error fields. This topic's domain contract and implementation remain unchanged. |
| features/ci-runner.md | `7c68c494e` | `apps/server/src/server.ts`, `docker-compose.yml`, `packages/shared/src/protocol.ts` | Reviewed area diff: changes are confined to speech capability/session/error fields and Compose image pins. This topic's domain contract and implementation remain unchanged. |
| features/kanban-assistant.md | `7c68c494e` | `apps/server/src/server.ts`, `apps/server/src/session.ts`, `packages/shared/src/ipc.ts`, `packages/shared/src/protocol.ts` | Reviewed area diff: changes are confined to speech capability/session/error fields. This topic's domain contract and implementation remain unchanged. |
| features/kb-usage.md | `7c68c494e` | `apps/server/src/server.ts` | Reviewed area diff: changes are confined to speech capability/session/error fields. This topic's domain contract and implementation remain unchanged. |
| features/llm-runners.md | `7c68c494e` | `apps/server/src/server.ts` | Reviewed area diff: changes are confined to speech capability/session/error fields. This topic's domain contract and implementation remain unchanged. |
| features/make-browser.md | `7c68c494e` | `apps/server/src/server.ts` | Reviewed area diff: changes are confined to speech capability/session/error fields. This topic's domain contract and implementation remain unchanged. |
| features/manual-qa.md | `7c68c494e` | `apps/server/src/server.ts`, `packages/shared/src/protocol.ts` | Reviewed area diff: changes are confined to speech capability/session/error fields. This topic's domain contract and implementation remain unchanged. |
| features/merge-runner.md | `7c68c494e` | `apps/server/src/server.ts`, `packages/shared/src/protocol.ts` | Reviewed area diff: changes are confined to speech capability/session/error fields. This topic's domain contract and implementation remain unchanged. |
| features/playwright-reader.md | `e97150c24` | `packages/shared/src/ipc.ts` | Reviewed area diff: changes are confined to speech capability/session/error fields. This topic's domain contract and implementation remain unchanged. |
| features/qa-stage-runs.md | `7c68c494e` | `apps/server/src/server.ts` | Reviewed area diff: changes are confined to speech capability/session/error fields. This topic's domain contract and implementation remain unchanged. |
| features/releases.md | `a8e2c9af3` | `apps/server/src/server.ts`, `docker-compose.yml`, `packages/shared/src/ipc.ts`, `packages/shared/src/protocol.ts`, `scripts/prod/deploy.sh` | Compose image pins changed; deploy.sh now loads compose_env.py from the deployed checkout. Updated the existing deployment paragraph. |
| features/task-preparation.md | `7c68c494e` | `apps/server/src/server.ts`, `packages/shared/src/ipc.ts` | Reviewed area diff: changes are confined to speech capability/session/error fields. This topic's domain contract and implementation remain unchanged. |
| image-retouch.md | `7c68c494e` | `apps/server/src/server.ts`, `packages/shared/src/ipc.ts`, `packages/shared/src/protocol.ts` | Reviewed area diff: changes are confined to speech capability/session/error fields. This topic's domain contract and implementation remain unchanged. |
| llm.md | `7c68c494e` | `apps/server/src/server.ts`, `apps/server/src/session.ts`, `packages/shared/src/protocol.ts` | Reviewed area diff: changes are confined to speech capability/session/error fields. This topic's domain contract and implementation remain unchanged. |
| machines.md | `7c68c494e` | `packages/shared/src/ipc.ts`, `packages/shared/src/protocol.ts` | Reviewed area diff: changes are confined to speech capability/session/error fields. This topic's domain contract and implementation remain unchanged. |
| projects.md | `bbce6383e` | `apps/server/src/github/service.test.ts`, `apps/server/src/github/service.ts`, `packages/shared/src/ipc.ts` | GithubService Pages redispatch and actions:write verified; updated the existing GitHub section. Remaining IPC diff is speech-only. |
| protocol.md | `073840a17` | `packages/shared/src/ipc.ts`, `packages/shared/src/protocol.ts` | Documented additive speech capability/WS/IPC metadata and separate model/tariff codes. |
| shared.md | `7c68c494e` | `packages/shared/src/componentConfig.test.ts`, `packages/shared/src/componentConfig.ts`, `packages/shared/src/ipc.ts`, `packages/shared/src/protocol.ts` | Verified componentConfig absolute POSIX/drive/UNC validation and additive speech error fields; documented both. |
| stt-runner.md | `7c68c494e` | `apps/server/src/server.ts`, `apps/server/src/session.ts`, `apps/server/src/stt/client.ts`, `apps/server/src/stt/remoteClient.test.ts`, `apps/server/src/stt/remoteClient.ts`, `apps/server/src/stt/sttSession.ts`, `docker-compose.yml` | Verified client deadline, one-shot outage, terminal close handling and public session propagation; updated transport section. |
| tts-runner.md | `7c68c494e` | `apps/server/src/server.ts`, `apps/server/src/session.ts`, `apps/server/src/tts/client/remoteTtsClient.ts`, `apps/server/src/tts/client/types.ts`, `apps/server/src/tts/ttsSession.test.ts`, `apps/server/src/tts/ttsSession.ts`, `docker-compose.yml` | Verified health polling, three-second HTTP body deadline and session error propagation; updated health section. |
| ui.md | `7c68c494e` | `apps/server/src/server.ts`, `packages/shared/src/protocol.ts` | Documented Core speech error payloads without claiming an owner UI implementation release. |
