---
title: github-installation-token-cache
date: 2026-12-06
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# github-installation-token-cache

## Changes

Added an in-memory installation token cache with a five-minute expiry margin,
bounded authentication refresh and one transient issuance retry. Added service
regressions for cache reuse, expiry, scope separation, restart and retry limits.

## Verified knowledge

GitHub App credentials are issued in Core's GithubService; git authentication
failures reach Core as relay exit codes and stderr. Installation tokens remain
in memory, while git output redacts credentials.

## Documentation

- docs/kb/protocol.md#github

## Validation

- Focused GithubService suite: 33 tests passed.
- `npm run gate:fast`: exit 0 with 12 Vitest workers (environment overrides only).
  Server: 255 test files passed, 4 skipped; 2669 tests passed, 53 skipped.
  Knowledge: 6 test files and 26 tests passed. Typecheck and build passed for both.
- Three earlier gate attempts hit the MCP 300-second timeout; their partial
  results are not counted as successful gates.

