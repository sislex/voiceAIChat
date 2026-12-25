---
title: user-memory-turns
date: 2026-12-25
machine: macmini-m5
author: unknown
---

# user-memory-turns

## Changes

Enabled user memory by default in native dev, wired preference extraction
to successful turns and exposed effective settings and owner inspection.

## Findings

The extractor had no production caller. Dispatch already selected facts
after snapshot assembly and recorded references to their revisions.

## Documentation

- docs/kb/server-internals.md (User memory fragment)

## Open questions

None.
