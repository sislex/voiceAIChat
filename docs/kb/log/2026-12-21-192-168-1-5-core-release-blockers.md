---
title: core-release-blockers
date: 2026-12-21
machine: 192-168-1-5
author: sislex
---

# core-release-blockers

## Changes

- Added safe Core-only release diagnostics and regression tests.

## Verified behavior

- Before publication, createJournal reports failed prerequisite names and missing Core data. Unrelated owner errors do not block Core.

## Documentation

- docs/kb/deploy.md (Release train execution)
