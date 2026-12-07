---
title: sisl-912-freshness-repair
date: 2026-12-07
machine: mac
author: voicechat-ci
---

# sisl-912-freshness-repair

## Review scope

Reviewed the 22 stale topics reported by `npm run kb:check -- --strict`,
their declared areas and the changes in implementation commit `bfedf6512`.
The stale report identifies that commit alone for each topic. Its complete
`server.ts` diff is one addition: the ChatAccounting warning callback.
No scope masks, exemptions, removed areas or gate changes are used.

## Per-topic evidence

| Topic | Reviewed change and conclusion |
| --- | --- |
| agent-api-access.md | server.ts logger callback only; API token issuance, scope and model authentication unchanged. |
| architecture.md | server.ts logger callback only; composition boundaries and service ownership unchanged. |
| clients.md | server.ts logger callback only; client distribution and release adapters unchanged. |
| data-auth.md | chatAccounting.ts, its regression test and server.ts: allowlisted admission reasons/status; documented safe logging. |
| deploy.md | server.ts plus reviewed minimal/public-build launchers and tests: token precedence, required token, IPv4/IPv6 preflight, PID and tree stop; updated text and added precise launcher areas. |
| features/ci-runner.md | server.ts logger callback only; Core CI bridge and owner stage selection unchanged. |
| features/kanban-assistant.md | server.ts logger callback only; widget authority and turn tool/context policy unchanged. |
| features/kb-usage.md | server.ts logger callback only; KB context assembly, telemetry and HTTP reports unchanged. |
| features/llm-runners.md | server.ts logger callback only; RemoteLlmClient, runner protocol and base-path behavior unchanged. |
| features/make-browser.md | server.ts logger callback only; Make browser bindings, routes and window orchestration unchanged. |
| features/manual-qa.md | server.ts logger callback only; Shared QA contracts, persistence and Kanban owner workflows unchanged. |
| features/merge-runner.md | server.ts logger callback only; merge contracts, bridge and Kanban owner gate execution unchanged. |
| features/qa-stage-runs.md | server.ts logger callback only; QA stage contracts, subscriptions and owner persistence unchanged. |
| features/releases.md | server.ts logger callback only; release planner, build/deploy scripts and artifact pins unchanged. |
| features/task-preparation.md | server.ts logger callback only; readiness contracts and preparation proxy/owner unchanged. |
| image-retouch.md | server.ts logger callback only; retouch admission, upload ownership and Image Studio adapter unchanged. |
| llm.md | server.ts logger callback only; model transport, tool policy and accounting bypass unchanged. |
| server-internals.md | server.ts and billing admission logging/test changes; documented callback wiring, preserving admission and settlement. |
| stt-runner.md | server.ts logger callback only; STT transport, health and capabilities unchanged. |
| testing-operations.md | minimal/public-build scripts and adjacent tests; documented checks. settings E2E now expects runner_unavailable from the 503 fixture, without VC_MIN_MEM_TTS override; updated text and precise area. |
| tts-runner.md | server.ts logger callback only; TTS health and outage contract already documented correctly and unchanged. |
| ui.md | server.ts logger callback only; public UI/voice contracts and published artifacts unchanged. |

The script review covers `withModelApi`, `stateOf`, `main`,
`applyModelApi`, `assertDevAvailable`, `claimDevPid`, `devDetached`,
`dev`/`startDev` and `killTree`, together with their adjacent tests.
The accounting review covers `logAdmissionFailure` and the error allowlist.
The settings E2E diff preserves disabled controls and saved-settings assertions
while aligning the outage expectation with the existing Core health contract.

## Documentation updates

Behavior updates are in deploy.md, data-auth.md, server-internals.md and
testing-operations.md. Other topics retain their reviewed behavior descriptions.
All 22 freshness markers are advanced with the configured KB CLI after review;
the generated index is rebuilt with `npm run kb:index`.

## Validation scope

This repair changes documentation only. Validation completed on m6:

- `node --test scripts/minimal.test.mjs scripts/public-build.test.mjs`: 18 passed, exit 0.
- `npm run test:files -- apps/server/src/billing/chatAccounting.test.ts`: 25 passed, exit 0.
- `npm run kb:index`: index regenerated, exit 0.
- `npm run kb:check -- --strict`: all topics fresh, links and package coverage valid, exit 0.
- `git diff --check`: exit 0.

No application typecheck, full repository gate or release gate is rerun for this
documentation-only repair. The supervisor owns the authoritative project gate rerun.
