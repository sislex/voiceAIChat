---
title: SCU-64: review owner topics after stand Bearer support
date: 2026-12-03
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# SCU-64: review owner topics after stand Bearer support

## Source review

Reviewed the 21 task-affected topics against their declared areas through
393984a3. The task changes standProxy.ts, server.ts and the corresponding tests.
Earlier changes in the review intervals were checked as follows:

- API access, clients and LLM runners: server assembly changes concern stand
  admission, Make windows and context snapshots; the runner transport and client
  artifact serving code did not change.
- Architecture and deployment: inspected server/turn assembly, package pins,
  Compose Make/Reader images, Docker npm retry flags and the deploy recovery
  path. A nonzero Compose completion with the previous healthy runtime is
  recoverable; unknown completion remains fenced.
- CI, manual QA, QA stages, merge, releases and task preparation: reviewed
  database/schema and shared IPC/protocol diffs. The database additions are
  message parent/selection columns, index and one-time backfill. Removed Core
  CI writers remain Kanban-owned; notification tests now await session readiness.
- Kanban assistant, LLM and KB usage: checked effective Required-context
  inheritance and tool-disable propagation in turns.ts, REST snapshots and
  knowledge MCP. Disabled whole MCP surfaces are not connected; individual KB
  tools reject calls before reading or recording usage.
- Make browser and server internals: checked stand admission and inspector
  credential forwarding, browserTarget/window binding, project-context RPC
  validation, message branch persistence and chat.history service-data projection.
- UI and image retouch: checked chat branch ownership, transactional sibling
  selection, history projection, session invalidation and shared message/IPC
  additions. Removed workflow repository writers match the existing Kanban
  ownership sections. Image Studio admission and retouch implementation did not
  change.
- STT/TTS: only shared server assembly and Make/Reader Compose image pins changed
  in their areas; voice transports and configuration remain unchanged.

## Documentation corrections

Updated agent-api-access.md, protocol.md, server-internals.md and
features/make-browser.md for full-access API/session Bearer lease admission,
HTTP/WS ownership checks and inspector credential forwarding. The access
response remains unchanged and Core credentials never reach the stand.
Updated features/kb-usage.md for disabled KB tools and removal of the local
kbHit helper. Added the active-history consumer contract to ui.md.

Other reviewed topics retain their current behavior descriptions; their checked
markers were advanced using the configured KB CLI.

## Validation

- npm run test:files -- apps/server/src/standProxy.test.ts apps/server/src/routes/rest.apiTokens.test.ts:
  34 tests passed in two files.
- npm run kb:index: passed.
- npm run kb:check -- --strict: the 21 task-affected warnings are resolved;
  11 pre-existing topics outside this task's source diff remain for the
  workflow's existing scoped exemption check.
- Reproduced that scoped KB check against base 533f8e709568c741c725113d7fbdbbad374eac0c:
  all 11 warnings qualified as pre-existing; strict freshness, links and package
  coverage passed (exit 0). The overlay was temporary and changed no KB files.
- No application source or gate policy changed in this repair.

