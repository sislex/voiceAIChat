---
title: billing-windows-contract-path
date: 2026-12-07
machine: mac
author: sislex
---

# billing-windows-contract-path

## Changes

- Fixed Billing contract filesystem paths in `src/main.ts` and `src/authority.test.ts` using `fileURLToPath` from `node:url` in the Billing owner checkout on branch `SISL-913`, based on `origin/dev`.
- Billing typecheck, build and the authority integration/startup test passed. Core `npm run gate:fast` passed with no applications selected for the documentation-only diff.

## Verified findings

- Both contract paths used URL `.pathname`; no other `.pathname` uses remain in tracked Billing TypeScript/JavaScript files.
- Other URL uses pass URL objects to Node APIs or use module URL `.href`.

## Knowledge base

- `docs/kb/data-auth.md#billing-reservation-service`

## Remaining verification

- Checks ran on macOS; Windows execution was not performed. Publishing and the PR to `dev` are handled by the task runner.
