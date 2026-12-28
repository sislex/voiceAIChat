---
title: plan-write-contract
date: 2026-12-28
machine: macmini-m5
author: unknown
---

# Plan write contract

## Changes

Added opt-in write validation for plans and worker splits, optional change
snapshots, a capability flag and REST types in Shared.

## Findings

Both parsers share validatePlan. Existing callers retain read-only access.
The file list helper flags truncation above 300 entries.

## Knowledge base

- docs/kb/shared.md (Write access and plan change snapshots)

## Scope

Server routes and execution remain unchanged.
