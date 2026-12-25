---
title: studio-scenarios
date: 2026-12-25
machine: macmini-m5
author: unknown
---

# studio-scenarios

## Changes

- Added scenario summaries, personal examples, favorites and versioned verification history.
- Reused the Studio turn checker and added cart state checks for both playback modes.

## Findings

- Mode capabilities already supply scenario metadata. Studio examples and favorites use separate private app_config keys and do not enter dispatch.

## Documentation

- docs/kb/server-internals.md
