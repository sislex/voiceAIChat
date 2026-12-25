---
title: studio-skill-moderation
date: 2026-12-25
machine: macmini-m5
author: unknown
---

# studio-skill-moderation

## Changes

Added versioned Studio proposals, manual moderation, Lab verification and
explicit router recommendations. Only controlled terms enter the shared method.

## Findings

Snapshot exclusion is checked against scripts/prod/snapshot-exclude.txt.
Identity supplies the tenant IDs used for the sharing allowlist.

## Documentation

- docs/kb/server-internals.md
- docs/kb/data-auth.md
