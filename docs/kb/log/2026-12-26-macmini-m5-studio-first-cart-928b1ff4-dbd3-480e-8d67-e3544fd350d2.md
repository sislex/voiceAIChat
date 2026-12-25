---
title: studio-first-cart
date: 2026-12-26
machine: macmini-m5
author: unknown
---

# studio-first-cart

## Changes

Added first-task guidance, explicit cart preference consent and scoped metrics.

## Findings

The cart provider already verifies quantity changes. First-task requests
reuse this result and the user memory repository. Decisions skip execution.

## Topic

- docs/kb/server-internals.md (Studio first cart tasks)
