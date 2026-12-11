---
title: minimal-core-health
date: 2026-12-08
machine: desktop-qg5vao1
author: Nikolay.Tola
---

# minimal-core-health

## Changes

- Changed the minimal dev supervisor Core health probe from `/healthz` to `/api/health`.
- Started the stand on Windows with Node.js 22.14.0; UI :29273 and Core :29787/api/health returned HTTP 200.

## Verified findings

- Core returns HTTP 404 for `/healthz`; the old probe prevented Core UI startup.

## Documentation

- docs/kb/deploy.md#public-minimal-build-sislexa-by

## Validation limits

- Minimal/public-build tests: 16 passed, 2 failed. Both public-build failures reproduce with scripts/public-build.mjs identical to origin/dev: Identity archive extraction and Windows paths in the live overlay.
- Quick gate could not start its child npm command on Windows: spawnSync npm ENOENT.
- Web Reader was disconnected, so browser verification was unavailable.
