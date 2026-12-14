---
title: sisl-907-sislexa-home
date: 2026-12-07
machine: mac
author: sislex
---

# sisl-907-sislexa-home

## Changes

Minimal, public builds and local stands now resolve working copies under SISLEXA_HOME/dev.
Stand state and runner configuration follow the same root. Explicit overrides retain priority.

## Verified facts

The shared resolver discovers an existing ~/sislexa-dev only when the preferred workspace
is absent, warns once and creates no directories or compatibility links. Minimal forwards
the resolved workspace to its child process. Tests cover root selection, overrides and fallback.

## Documentation

- docs/kb/deploy.md: Public minimal build and isolated local stand sections.
