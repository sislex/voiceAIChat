---
title: minimal-project-model-env
date: 2026-12-07
machine: mac
author: sislex
---

# minimal-project-model-env

## Changes

- Minimal dev/prod resolve model API defaults from Core's root `.env`, below CLI and process settings.
- Added append-only migration from the workspace thin client with private permissions and secret-free logging.
- Added regression coverage for priorities, migration, missing tokens and preservation of existing settings.

## Verified details

- `public-build.applyModelApi` gives token files precedence; minimal clears an inherited token-file setting when a CLI token is supplied.
- Native Node `parseEnv` keeps this entry point dependency-free before installation.

## Updated topics

- docs/kb/deploy.md#public-minimal-build-sislexa-by
- docs/kb/testing-operations.md#minimal-stand-regression-checks

## Validation

- `node --test scripts/minimal.test.mjs`: 13 passed.
- `git diff --check`: passed.
- `npm run gate:fast`: exit 1 after automatic full-gate selection, at `e2e/settings.e2e.test.ts:308` (TTS reason expected memory diagnostics, received generic unavailability).
- `npm run test:files -- e2e/settings.e2e.test.ts`: same failure both with the task diff and on clean `origin/dev` at `8c9e45aa6e37ef0b3ba878b724f435f24dead411`. This unrelated baseline failure remains.
