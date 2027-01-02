---
title: release-deploy-retry
date: 2027-01-02
machine: macmini-m5
author: unknown
---

# release-deploy-retry

## Changes

Added linked deployment retries and short API rejection reasons to release_deploy.

## Findings

Kanban resolves the production target on each POST. The linked preparation supplies
the CI agent, while a deployment attempt stores the production agent.

## Documentation

- docs/kb/features/kb-usage.md (fragment)

## Open questions

None.
