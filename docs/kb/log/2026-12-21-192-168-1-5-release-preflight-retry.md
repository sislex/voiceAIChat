---
title: release-preflight-retry
date: 2026-12-21
machine: 192-168-1-5
author: sislex
---

# release-preflight-retry

## Changes

Added bounded retries for Release Center reads during preflight. Offline tests
cover transient recovery, exhaustion, rejection and resuming from the journal.

## Findings

The Release API request helper propagated the first timeout. Both preflight
checks now retry transient reads without replaying publication or branch creation.

## Documentation

- [Release train execution](../deploy.md#release-train-execution-c01)
