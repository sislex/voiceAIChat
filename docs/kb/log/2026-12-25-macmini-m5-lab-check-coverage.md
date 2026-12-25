---
title: lab-check-coverage
date: 2026-12-25
machine: macmini-m5
author: unknown
---

# lab-check-coverage

## Changes

Added owner-scoped laboratory coverage, revision impact reports, free technical
probes and behavioral verdicts with tool failure reasons.

## Findings

Turn snapshots carry applied item revisions. Lab results need their own copy
because conversations can be deleted after execution. Legacy checks already use
kind for their assertion, so behavioral checks wrap the assertion in expected.

## Documentation

- docs/kb/server-internals.md — Instruction laboratory, check coverage (9.1–9.2).
