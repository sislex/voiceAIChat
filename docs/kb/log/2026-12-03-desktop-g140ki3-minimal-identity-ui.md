---
title: minimal-identity-ui
date: 2026-12-03
machine: desktop-g140ki3
author: unknown
---

# Minimal Identity UI preparation

## Changes
- Added startDev in scripts/minimal.mjs: runs Identity build:ui before public:dev on every start and checks both login/account HTML outputs.
- Build failures return a nonzero status before starting services.
- Added tests for repeated builds, command ordering, forwarded options, failure with existing outputs and either missing page.
- Updated docs/kb/deploy.md and regenerated the KB index.

## Verified evidence
- Reviewed scripts/minimal.mjs, scripts/minimal.test.mjs and the workspace Identity package.json (build:ui builds login and account).
- node --test scripts/minimal.test.mjs: 8 passed.
- Real startDev preparation against /home/Nikolay/sislexa-dev: both Identity UI builds and output checks passed; service callback intentionally skipped for isolated verification.
- git diff --check passed.
- npm run kb:check exited 0 with seven existing topic freshness warnings.

## Remaining limitation
- gate:quick --base 9c2c2997d4db54901fa2cb6fe25d30c069e93cf3 cannot start: Core node_modules/tsx contains Windows esbuild while execution uses WSL/Linux. This matches the earlier storage-node failure and is independent of Identity assets.
- No full-stack startup validation, commit or push was performed.
