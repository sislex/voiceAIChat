---
title: lab-run-journal
date: 2026-12-25
machine: macmini-m5
author: unknown
---

# lab-run-journal

## Changes

- Added the owner-scoped run journal, outcome-aware quality metrics, machine limits and budget reservations.
- Added retry, cancellation, sandbox isolation and 240-run scheduler tests.

## Findings

- Original queue timestamps come from experiment creation. Retries keep their own enqueue time and parent ID in result_json.
- A lane cooldown applies to the retry as well as other experiments.

## Documentation

- docs/kb/server-internals.md, Instruction laboratory
