---
title: windows-minimal-docker
date: 2026-12-04
machine: desktop-qg5vao1
author: Nikolay.Tola
---

# windows-minimal-docker

## Changes

Ported the Windows credential path and ACL support from 52a3aae02. Container configuration now uses POSIX joins even on Windows hosts. Preserved unrelated working-copy contents.

## Validation

Native Windows ACL integration: 1 passed. Component installation: 2 passed, including container paths and preservation of existing credentials. Shared path/configuration: 38 passed. ACL logic: 2 passed. Shared and Component Runtime typechecks emitted no diagnostics.

Quick gate could not start its selected full gate on Windows: spawnSync npm ENOENT. It is not a passing gate.

Docker preparation reached image pull, then GHCR returned unauthorized. GitHub CLI reports invalid saved credentials (HTTP 401). No running application or successful health checks are claimed.

## Documentation

- docs/kb/deploy.md: Public minimal build
- docs/kb/data-auth.md: Component credential storage on Windows

## Remaining

Reauthenticate registry access, pull/build the images, start containers and verify readiness and HTTP access. Complete the required gate in a supported environment before commit.
