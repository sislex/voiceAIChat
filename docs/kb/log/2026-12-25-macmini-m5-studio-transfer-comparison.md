---
title: studio-transfer-comparison
date: 2026-12-25
machine: macmini-m5
author: unknown
---

# studio-transfer-comparison

## Changes

Added verified skill extraction, parallel paired trials, explicit recovery,
dependent mode validation, selection, publication and rollback in Core.

## Findings

Lab activity supplies structured arguments through toolEvidence. The existing
Studio journal can reserve a comparison batch atomically through createStudioTrial.

## Documentation

- docs/kb/server-internals.md, Instruction laboratory
- docs/kb/protocol.md, Laboratory experiments
- docs/kb/shared.md, Studio experiment types

## Scope

Published editions are experiment-local. No automatic turn or background changes.
