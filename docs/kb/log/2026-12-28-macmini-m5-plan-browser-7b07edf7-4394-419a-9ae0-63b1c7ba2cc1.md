---
title: plan-browser
date: 2026-12-28
machine: macmini-m5
author: unknown
---

# plan-browser

## Changes

- Added exclusive browser checks against the plan worktree and server-owned commit reporting.

## Findings

- Preview actions need the browser URL without ro. Other services retain read-only access.
- The process registry supports cleanup by plan identity across restarts.

## Topic

- docs/kb/server-internals.md

## Open questions

- None.
