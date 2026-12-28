---
title: role-plan-writes
date: 2026-12-28
machine: macmini-m5
author: unknown
---

# role-plan-writes

## Changes

Connected role workers, worktrees, recovery and pending change publication.

## Findings

A workspace needs durable location data even before any changes exist and
after conversation deletion. Recovery uses Git commit order, since declaration
order can differ from execution order.

## Topic

- docs/kb/server-internals.md (Role plans with file changes)
