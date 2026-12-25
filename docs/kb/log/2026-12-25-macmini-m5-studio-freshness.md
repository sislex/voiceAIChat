---
title: studio-freshness
date: 2026-12-25
machine: macmini-m5
author: unknown
---

# studio-freshness

## Changes

- Added Studio fingerprints, source comparisons, a persistent recheck queue and version reports.
- Connected checked Lab runs and restricted both GET routes to administrators and mode owners.

## Findings

- Turn snapshots contain applied built-in revisions and observed tool schemas.
- Stored KB document bodies can be resolved from Lab conversation usage sections.

## Documentation

- docs/kb/server-internals.md

## Integration

- Paid execution requires an injected executor and an explicit budget.
