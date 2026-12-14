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

## Follow-up: affected-topic reconciliation

The supervisor's task gate passed (64 selected cases, exit 0); the subsequent
KB strict check rejected five stale topics. No runtime or test change was needed.

- architecture.md: reviewed tracked GitHub changes in 9bc4b3196 and 337f8506b;
  documented Core ownership of the cache and App-based organization verification.
- data-auth.md: reviewed the same service/route changes; distinguished personal
  verification from App verification and documented memory-only token scope.
- deploy.md: checked constructor environment snapshot and installationToken;
  documented restarting Core after App ID/key changes without new configuration.
- projects.md: checked accessFor, credentialFor and gitRun authorization order;
  documented reuse without adding persisted project secrets or bypassing access checks.
- server-internals.md: checked 337f8506b and the preceding 0cffaa8fc stand-file
  changes. Existing createParents documentation matches projectPreview/userStand;
  added bounded token refresh and propagation between REST operations.
- protocol.md: clarified that App verification can reuse a cached token.

All six topics were touched through the KB CLI after review. Explicit file paths
were needed for deploy.md because the bare name deploy resolves to a directory.
Focused service tests passed again (33); server typecheck passed. Strict KB check
now reports only the pre-existing clients.md change from 9bc4b3196, which the
supervisor's scoped check already exempts. No exemption or gate logic was changed.

