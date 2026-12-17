---
title: release-docker-cleanup
date: 2026-12-17
machine: 192-168-1-5
author: sislex
---

# release-docker-cleanup

## Changes

- Added local Docker retention, pruning and Colima trim to the release train and storage build.

## Findings

- Owner builds run concurrently and journal locks only cover one ID. A shared lock now covers both entry points through cleanup.

## Documentation

- docs/kb/deploy.md (Release train execution)
