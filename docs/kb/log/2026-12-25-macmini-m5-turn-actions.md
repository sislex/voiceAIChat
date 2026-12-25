---
title: turn-actions
date: 2026-12-25
machine: macmini-m5
author: unknown
---

# Turn actions

Added attempt links, saved Lab tasks and references, isolated mode drafts and action availability.
The conversation importer builds a task from a user message and prior history. The new save route
anchors that import at the recorded last message and persists the expected answer separately from
the prompt. Drafts never enter the active mode during save.

Updated [Instruction laboratory](../server-internals.md#instruction-laboratory-2026-12-23).
Verified the REST flow and the next model request in `turnActions.test.ts`.
