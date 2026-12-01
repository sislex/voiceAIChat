---
title: make-stand-window-recovery
date: 2026-12-01
machine: alexeys-macbook-air-tailae39a6-ts-net
author: alexeyrozhnov
---

# make-stand-window-recovery

## Changes

Added authorized Make window status/close RPCs and persisted window intent in Reader model targets.

## Verified findings

Reader previously started sessions without the Make window intent; a runner restart lost headed mode.
The paired Reader implementation probes readiness and performs one recovery per command.

## Documentation

- docs/kb/features/make-browser.md

## Validation

Colocated authority and Reader target tests cover ownership and RPC behavior. Paired Make and Reader releases are required.
