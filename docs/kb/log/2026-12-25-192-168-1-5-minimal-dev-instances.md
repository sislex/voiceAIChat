---
title: minimal-dev-instances
date: 2026-12-25
machine: 192-168-1-5
author: sislex
---

# minimal-dev-instances

## Changes

- Added named minimal dev instances and configurable port offsets.
- Tested separate supervisors, generated service settings and busy ports.

## Findings

- Component dependency URLs persist in each config.json. Changing the port offset
  also requires updating these URLs and both public URLs in the state environment.
- Named minimal stop and status bypass Docker.

## Updated topic

- [Minimal stand regression checks](../testing-operations.md#minimal-stand-regression-checks)
