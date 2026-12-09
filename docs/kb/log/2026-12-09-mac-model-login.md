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
