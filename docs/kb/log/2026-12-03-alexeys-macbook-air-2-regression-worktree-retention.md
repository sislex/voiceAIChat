---
title: regression-worktree-retention
date: 2026-12-03
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# regression-worktree-retention

## Changes

Kanban now removes successful regression worktrees and retains failed ones until
the next release request or two hours after completion. Cleanup checks exit status,
prunes stale Git registrations and retries unavailable machines. Reconciliation
restores deadlines from persisted release steps.

## Verified findings

The manager lives in sislexa-kanban. Its previous finally block ignored nonzero
cleanup results, did not prune, and did not recover cleanup after restart.
The shared dependency checkout must remain untouched.

## Documentation

- docs/kb/features/releases.md, Release branches

## Validation

Real Git worktree cleanup and timer/restart tests accompany the owner change.
