---
title: agent-installer-check
date: 2026-12-17
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# agent-installer-check

## Startup check

Core verifies the Windows installer path before loading the server module.
A temporary fixture covers both the present and missing file cases.

## Findings

The Agent 0.29.1 installers entry point eagerly re-exports the Windows
module even on non-Windows hosts. See [Agent artifact ownership](../machines.md#agent-artifact-ownership).
