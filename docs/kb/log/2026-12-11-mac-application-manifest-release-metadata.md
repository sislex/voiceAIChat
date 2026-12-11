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

## Project gate KB reconciliation

The task test gate passed; scoped strict KB validation rejected data-auth,
server-internals and shared because the release-metadata change touches their
tracked areas. Reviewed each topic's areas and the corresponding source diff.

- data-auth: deploymentProfiles.ts adds display-only metadata; ChatRepo,
  schema.ts and snapshot-exclude.txt establish durable queue preference and
  user-input persistence. Documented both without changing authorization.
- server-internals: deploymentApplications.ts loads/project pins at registration;
  session.ts/accountAccess.ts and TurnManager connect authorized queue controls.
- shared: deploymentProfiles.ts supplies optional release strings; protocol.ts,
  types.ts and questions.ts define queue controls and persisted answer forms.
  Existing Codex start telemetry documentation remains applicable.

Updated those existing topics and recorded checked HEAD with the KB CLI.
Unscoped strict validation now reports only the 26 pre-existing stale topics
already exempted by the supervisor's scoped check.

## Validation

Targeted deployment application and shared profile tests: 25 passed.
`npm run gate:fast`: exit 0; the planner expanded to gate:all. Typechecks,
workspace tests and frontend/Core UI artifact checks passed. Server suite:
2715 passed, 55 skipped. Browser integration was disabled by its default setting.
