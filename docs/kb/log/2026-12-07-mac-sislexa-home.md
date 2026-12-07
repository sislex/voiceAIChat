---
title: sislexa-home
date: 2026-12-07
machine: mac
author: sislex
---

# sislexa-home

## Changes

Release planning and execution share SISLEXA_HOME path resolution, defaulting to
~/.sislexa. Added independent legacy directory fallback with one warning and
per-journal legacy lookup for resume. Protected-root checks remain unchanged.

## Verified behavior

The previous worktree root was ~/sislexa-worktrees; execution stored journals and
private clones under ~/.local/state/sislexa/release-train. Resume must check the
legacy journal even when the new state directory already exists.

## Documentation and validation

Updated docs/kb/deploy.md in the existing release train sections.
node --test scripts/release-train.test.mjs scripts/release-train-run.test.mjs:
108 tests passed.
The first gate exposed a pre-existing missing compose_env.py in the volume migration
fixture (unchanged from origin/dev bc3ab0a968a845e678cfce6d4ec8e9bb1c58cfef).
Copied the real helper into that fixture; test:files for affected-check.test.mjs
then passed. Documented the fixture requirement in testing-operations.md.
Final npm run gate:fast passed (exit 0; expanded Core gate: 288.18 seconds),
including typechecks, tooling/workspace tests, frontend artifacts and browser integration.

## Open questions

None.
