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

## Remaining work

- None.
