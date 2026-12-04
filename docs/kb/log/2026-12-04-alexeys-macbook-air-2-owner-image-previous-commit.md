---
title: owner-image-previous-commit
date: 2026-12-04
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# owner-image-previous-commit

## Changes

- Prefer installed release identity and deployment operation metadata over container metadata.
- Refuse unknown previous identity before owner pinning.
- Verify effective owner image references and IDs after Compose up.
- Add regression coverage for operation metadata, fallback, fail-closed behavior and image mismatch.

## Verified findings

- Previously, missing Core container metadata silently emitted an empty switch map.
- The release wrapper sources production.env before pinning; selected target metadata must be preserved while loading the previous release identity.

## Knowledge topic

- docs/kb/deploy.md#release-owner-image-verification

## Workflow KB repair

- The supervisor's task gate passed; its scoped strict KB check rejected
  features/releases.md and testing-operations.md as stale.
- Reviewed their area diffs since the previous checked commits, including owner
  pins, minimal/public stand changes and the owner image verification change.
- Added the host-side release verification contract and focused regression
  coverage to those existing topics, then refreshed their checked markers.
- Re-ran the 9 owner image switch tests, 4 release wrapper tests and task planner
  successfully. This repair changes documentation only.

## Remaining work

- The supervisor reruns the complete scoped workflow check.
