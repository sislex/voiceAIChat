---
title: studio-library-replacements
date: 2026-12-26
machine: 192-168-1-5
author: sislex
---

# Studio library replacements

## Change

Prioritize the current compatible revision before filling the five slots.
Report why a current revision cannot be used.

## Findings

The knowledge demo has free v1. Catalog order could fill all five slots
before reaching it. The HTTP regression test repairs a stale v0 reference
and checks the persisted graph.

## Documentation

- docs/kb/protocol.md (Studio library maintenance)
- docs/kb/server-internals.md (Studio library graph checks)
- docs/kb/shared.md (StudioLibraryIssue replacement reasons)
- docs/acceptance/studio-q3-20-server.md (20.3)
