---
title: package-launcher-check
date: 2026-12-22
machine: 192-168-1-5
author: sislex
---

# package-launcher-check

## Changes

- Check the selected build agent's launcher before Core UI confirmation.
- Validate the job ID and filter launcher output before recording the result.

## Findings

- Release Center preflight does not verify the agent's executable. The launcher
  acknowledges a detached Core UI job with an id and kind.

## Documentation

- docs/kb/server-internals.md (Operator Make stands)
- docs/kb/features/kb-usage.md (Operator confirmation and launcher diagnostics)
