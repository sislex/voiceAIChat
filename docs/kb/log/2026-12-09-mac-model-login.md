---
title: model-login
date: 2026-12-09
machine: mac
author: sislex
---

# model-login

## Implementation

Added the dependency-free model-login CLI with authenticated capability preflight,
private shared token storage, Claude apiKeyHelper, Codex command-backed auth and
current-format profile, reversible settings changes, partial logout and status.
The npm scripts include the command and its regression suite.

## Verified behavior

Temporary-home tests cover byte-exact restoration, existing and absent configs,
foreign settings, token transport and permissions, failed health checks,
redirect rejection, idempotency and partial connections. The opt-in installed
CLI smoke reached the loopback proxy with file-backed synthetic credentials on
Claude Code 2.1.332 and Codex 0.172.0. No production model endpoint was called.

## Knowledge

Updated docs/kb/llm.md, Local CLI authentication: subscription or Sislexa Core.
The current Codex profile is a separate sislexa.config.toml; command-backed
provider auth removes the need to export a token into every shell.
Claude helper selection was verified with synthetic subscription credentials
and inherited API credentials.

## Project-gate KB repair

The task test gate passed, but scoped strict KB validation rejected architecture,
conventions and testing-operations: their areas include the changed root manifest
or scripts. Reviewed their affected history before touching markers. Architecture
and conventions only had this task's manifest changes; testing-operations also
had the pre-existing Compose Kanban image pin from e3bccd0c1, with no change to
service wiring or test behavior.

Added the local CLI boundary, tooling inventory and focused-test documentation
to those three topics and refreshed their checked markers. Validation:
`node --test scripts/model-login.test.mjs` passed 17 cases with the installed-CLI
opt-in case skipped; `npm run kb:check` exited 0 and reported only the same 17
pre-existing topics already exempted by the supervisor. No implementation,
test selection or gate rules changed. The supervisor reruns scoped strict validation.

## Validation

- `MODEL_LOGIN_LIVE_CLI=1 node --test scripts/model-login.test.mjs`: 18 passed,
  zero failures or skips, including installed-client authentication against the stub.
- `npm run gate:fast`: exit 0 on the final implementation; full local log in
  `.git/model-login-gate-final.log` (the first successful run is in
  `.git/model-login-gate.log`).
- `git diff --cached --check`: passed.

## Scope

Core provider routes are supplied by the parallel task. Delivery Control consumes
the shared token path through its own worker integration.
