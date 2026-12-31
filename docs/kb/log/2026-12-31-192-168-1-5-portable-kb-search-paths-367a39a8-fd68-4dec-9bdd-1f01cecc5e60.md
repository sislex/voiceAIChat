---
title: portable-kb-search-paths
date: 2026-12-31
machine: 192-168-1-5
author: sislex
---

# portable-kb-search-paths

## Changes

- Normalized generated document IDs and prepared source paths in kb-tools 0.1.2.
- Added Windows and POSIX path tests and prepared document assertions.

## Findings

- Native relative paths exposed platform separators in the search index.

## Documentation

- docs/kb/features/project-knowledge-base.md (fragment)

## Remaining work

- Release and pin the new archive in Core UI.
