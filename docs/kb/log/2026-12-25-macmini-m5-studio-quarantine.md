---
title: studio-quarantine
date: 2026-12-25
machine: macmini-m5
author: unknown
---

# studio-quarantine

## Changes

- Added exclusion counters, version quarantine and mandatory incident verification.
- Enforced dependency restrictions at scenario execution and queue dispatch.

## Findings

- Studio item trust uses retained snapshots. Learning review can verify the candidate
  without storing the original prompt or answer in the incident ledger.

## Updated topic

- docs/kb/server-internals.md
