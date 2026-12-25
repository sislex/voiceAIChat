---
title: studio-graph-models
date: 2026-12-26
machine: macmini-m5
author: unknown
---

# studio-graph-models

## Changes

Stage graph admission resolves model names with the Laboratory matcher before dispatch.

## Findings

The Claude chat menu stores aliases. Comparing those directly with pinned IDs rejected valid models.

## Documentation

- docs/kb/server-internals.md (Stage graph model names)
- docs/acceptance/studio-q3-6-server.md
