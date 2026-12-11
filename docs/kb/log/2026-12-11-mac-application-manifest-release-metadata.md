---
title: application-manifest-release-metadata
date: 2026-12-11
machine: mac
author: sislex
---

# application-manifest-release-metadata

## Changes

Added optional release metadata to DeploymentApplication and the applications endpoint, with explicit owner mappings and tolerant pin readers. Added endpoint coverage for precedence, fallback, missing/malformed manifests, public-field filtering and legacy compatibility.

## Verified facts

The endpoint previously returned the deployment configuration without release metadata. Owner pins use tools, packages and providers collections. Storage has no pinned entry in these sources; release timestamps are not inferred.

## Documentation

- docs/kb/deploy.md#application-manifest-release-metadata

## Validation

Targeted deployment application and shared profile tests: 25 passed.
`npm run gate:fast`: exit 0; the planner expanded to gate:all. Typechecks,
workspace tests and frontend/Core UI artifact checks passed. Server suite:
2715 passed, 55 skipped. Browser integration was disabled by its default setting.
