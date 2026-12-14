---
title: sisl-917-gate-reconciliation
date: 2026-12-09
machine: mac
author: voicechat-ci
---

# SISL-917 gate reconciliation

The supervisor's task gate passed 181 tests in 15.036 seconds with exit code 0
at `3aa660f48`. The subsequent scoped strict KB check rejected six topics.
This repair changes documentation only.

## Evidence by topic

- `data-auth.md`, reviewed from `4eb21c57`: the area diff contains only
  `db/chatSettings.test.ts`, `db/promiseAudit.test.ts` and the speech capability
  wiring in `server.ts`. Documented test-only SQLite busy_timeout=0 and the
  dependency-sensitive successful-audit cache. The speech change uses
  `speechMemOverrides` and changes no persistence or authorization behavior.
- `features/ci-runner.md`, from `bfedf6512`: `mcp/runProcesses.ts` adds
  `terminationGraceMs` with a 10000 ms default; the other area change is the
  same speech wiring and does not change CI orchestration. Updated the process
  registry section and its regression description.
- `llm.md`, from `ad86fcbc6`: only `mcp/runProcesses.ts` changed in areas.
  Documented the optional grace period under managed task process ownership.
- `machines.md`, from `197b55cf5`: only the process helper and its test
  changed. Confirmed ownership checks remain intact and linked the process
  registry contract.
- `protocol.md`, from `197b55cf5`: the area diff only moves the 113 REST
  cases into five files sharing `restHarness.ts`. Added their current locations;
  no public wire or authorization changes.
- `server-internals.md`, from `ffc3bdb6a`: reviewed the test reorganization,
  process helper, `llm/remoteClient.ts`, `llm/toolTransitClient.ts`,
  `makeBridge/projectPreview.ts` and `makeBridge/userStand.ts` changes.
  The existing Make Git section already describes Bash directory identity and
  the gzip/Node bootstrap for Windows. Added transit heartbeat and single
  pre-start refusal retry behavior and deployment/REST test organization.

All six topics were touched only after comparing their checked-to-HEAD area
diffs with their relevant text. No areas or gate exceptions were changed.

## Validation

- `npm run kb:index`: exit 0.
- `git diff --check`: exit 0.
- `npm run kb:check -- --strict`: exit 1 solely for the same 18 pre-existing
  topics exempted by the supervisor's scoped checker. None of the six repaired
  topics remains stale; no missing-instruction or broken-link errors appeared.
- No implementation or tests changed in this repair. Full gates, typecheck,
  lint and build are left to the supervisor as requested.

The earlier performance result remains unchanged: the complete 2758-case server
run took 33.58 seconds, so the 20-second target is not established by this repair.
