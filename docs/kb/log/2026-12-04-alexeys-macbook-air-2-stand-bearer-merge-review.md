---
title: stand-bearer-merge-review
date: 2026-12-04
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# stand-bearer-merge-review

## Review scope

Reviewed merge HEAD 2a301bebb81052e422c45988f7fcffa2ad0f0984 against
its dev parent 294dc805d3677e83a10bd79ebb7621793bd9ce40 (origin/dev).
This worktree is the Core owner, despite the task's Core UI project label.
No runtime code, commits or pushes were produced.

## Per-topic evidence

Compared each topic's checked-to-HEAD source areas before advancing freshness.
The net source differences for agent-api-access and protocol are the stand
Bearer integration tests and, for agent-api-access, server assembly. The
server-internals interval additionally includes standProxy admission and the
pooled GET retry regression; the latter is already documented in that topic.
Read standHeaders, standCookies, forward, admitted, authorized and the access
handler, and verified the server.ts Identity/inspector diff.

For clients, features/kanban-assistant, features/llm-runners,
features/make-browser, features/manual-qa, features/merge-runner,
features/qa-stage-runs, features/task-preparation, image-retouch, llm and ui,
the tracked net source difference is server.ts stand authentication and
inspector forwarding. Their transport, workflow, voice-independent runner,
image and message contracts retain their existing descriptions.

For deploy, features/ci-runner, features/releases, stt-runner and tts-runner,
the differences are the same server wiring and the Kanban Compose image pin.
Voice implementation and configuration are unchanged. Architecture also tracks
package.json: reviewed the Core UI archive pin, minimal launcher commands and
tooling test additions; these do not move subsystem ownership.

For features/kb-usage, reviewed the current turns.ts disabledTools mapping and
knowledge MCP guards before telemetry/service calls. Its checked interval also
contains lexicalOnly propagation through autoContext/scoped/service/types,
model API tool restrictions and Git maintenance suppression in kb/sources.ts.
The existing topic already describes lexical retrieval and model API policy.
Confirmed that the tracked Core db/repos/kbHit.ts implementation is absent.
Data-auth's relevant source change is the same server.ts authentication wiring.

## Corrections

Updated ui with the verified Core boundary for a cookie-less thin client.
Updated data-auth and agent-api-access to state the 15-second positive admission
cache, rather than claiming uncached checks on every request. Expanded the
existing server-internals stand proxy section with a searchable standProxy
source map, user-stand target checks, inspector Authorization precedence and
stand-cookie CSRF translation. Clarified disabled KB calls in features/kb-usage.
The existing protocol and Make descriptions were retained and checked.

## Gaps and owner limits

Core Bearer support, inspector access, standProxy discovery and KB tool disables
are confirmed. Thin-client JSON/WS URL rewriting, local listener allocation,
Docker port publication and configured-token/captured-session logout behavior
cannot be verified: apps/thin-client, packages/ui/src/App.tsx and the
shell-and-routes topic are absent in this owner checkout. Recorded this boundary
in ui; did not invent an owner implementation or a duplicate shell topic.
These two client-side gaps remain for the Core UI owner source review.
No change here proves a deployed browser preview or end-to-end thin-client WS.

## Validation

npm run test:files -- apps/server/src/standProxy.test.ts
apps/server/src/routes/rest.apiTokens.test.ts: 35 tests passed in two files.
Touched all 21 required topics plus data-auth using the KB CLI at merge HEAD.
npm run kb:index passed. npm run kb:check -- --strict exits 1 only for the two
supplied pre-existing topics conventions.md and testing-operations.md; their
checked markers were preserved. No other freshness, link or package warnings
were reported. Thin-client server.test.mjs is not present and was not run.
