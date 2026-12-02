---
title: sisl-890-exec-memory
date: 2026-12-03
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# sisl-890-exec-memory

## Changes

Bound exec-stream JSON records and HTTP errors; split oversized agent chunks before
serialization so they cannot bypass the existing slow-consumer queue budget.
Added transport regression tests for overload, disconnect and malformed records.

## Findings

Core's streaming registry does not accumulate output. The extracted Kanban
ReleaseManager still accumulated unbounded stage output and materialized it in
database records. Owner profiles reproduce the issue; its fix retains 256 KiB
tails and writes complete regression output on the execution machine.

## Documentation

- docs/kb/server-internals.md
- docs/kb/conventions.md
- Kanban docs/kb/releases.md and docs/evidence/SISL-890 (commit 49bbb87)
- Owner validation: gate:fast typecheck + 176 tests passed; the 1 GiB
  profiled regression passed with 212,238,336 bytes sampled peak RSS.

## Validation and inherited gate blocker

Core `npm run gate:task -- --base HEAD` passed typecheck and all 12 transport
tests (exit 0). Owner `npm run gate:fast` passed typecheck and 176 tests.
Core `npm run gate:fast` was attempted twice; both remote calls exceeded 300 s.
The second attempt saved its output in `artifacts/sisl-890-gate-fast.log`
and completed the Core typecheck before running the server suite.

That suite exposed two existing failures: `rest.machines.test.ts:457`
(agent version) and `rest.conversations.test.ts:945` (agent download).
Both failed again in a targeted rerun (132 passed, 2 failed) and on clean
`origin/dev` at `75cc5491d3a6e89a6a200a7a90eedcd8b73444e8` with task
changes stashed (again 132 passed, 2 failed). The task branch and changes
were then restored.

The pinned `@sislexa/agent@0.26.2` exports `dist/voicechat-agent.cjs`,
but the installed package and downloaded immutable
`sislexa-agent-0.26.2-acdcb5c68a80.tgz` lack that file. Core
`agents/agentScript.ts` serves and hashes the owner-built bundle directly;
it does not rebuild owner source. The required Core gate is therefore not
reported as successful. The Agent artifact needs correction in its owner flow.

## Scope

The allocation profiles use the real release manager with synthetic machine
output and an in-memory database on m2. They do not establish the exact retaining
objects of the December production crash; no production deployment was performed.
