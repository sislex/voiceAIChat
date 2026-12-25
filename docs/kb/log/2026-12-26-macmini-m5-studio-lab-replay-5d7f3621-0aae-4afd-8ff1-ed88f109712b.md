---
title: studio-lab-replay
date: 2026-12-26
machine: macmini-m5
author: unknown
---

# studio-lab-replay

## Changes

- Clean cart commands and pin Lab model selection.
- Report admission errors and bound replay time.

## Findings

- A rejected start can broadcast an error without writing a reply.
- A mode dispatcher could override the experiment model.
- The demo added read after permission selection and inherited the automatic plan.

## Knowledge

- docs/kb/server-internals.md (fragment)

## Remaining verification

- Live Model API acceptance on a configured private stand.
