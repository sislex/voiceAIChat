---
title: release-train-contract-pairs
date: 2026-12-19
machine: 192-168-1-5
author: sislex
---

# release-train-contract-pairs

## Changes

- Pin the main package and contracts from one verified owner release. Validate the pair before Core branch creation.
- Stage shared workspace dependencies and refresh lockfile peers from the verified archives.

## Findings

- Make, Web Reader, Playwright Reader and Image Studio already pack the contracts workspace in their release scripts.
- Kanban has no matching npm pair. Image Studio pins the pair in the artifact inventory only.

## Documentation

- docs/kb/deploy.md
