---
title: Cross-platform minimal dev bootstrap
date: 2026-12-03
machine: desktop-g140ki3
author: Codex
---

# Cross-platform minimal dev bootstrap

## Changes

- Prepare Core's schema and registration defaults through VoiceChatDb, then close it.
- Prepare Identity's schema, Standard capabilities and test accounts before starting services.
- Reject occupied ports and duplicate state supervisors; stop services on startup/runtime failure.
- Include OS, architecture and Node ABI in the dependency installation fingerprint.
- Keep existing dev states, but place fresh default states in host-native home storage.
- Validate Windows absolute paths and private ACLs without weakening POSIX checks.
- Resolve the current Core Component Runtime for dev Identity/Billing without editing owner packages.

## Verified findings

Two-process SQLite WAL access fails with SQLITE_PROTOCOL on this WSL 1 machine
on both drvfs and wslfs, including identical driver pairs. Sequential WAL access
and the isolated rollback-journal comparison succeed. Relocating files alone
does not solve that failure. Core's old configureDev ignored its subprocess exit.
The WSL 1 network stack also accepted a second bind to a listening port; a TCP
connection probe is therefore used alongside temporary bind reservations.

## Validation

- Existing and fresh dev states started successfully on WSL 1; repeated minimal:dev
  reused dependency installations and rebuilt Identity UI.
- Core, Identity, Billing, Storage and UI health checks passed, as did all three
  component readiness endpoints.
- Missing npm injection returned exit 1 with a service-specific diagnostic.
- Bootstrap/stamp tests pass; the bootstrap suite also passes in native Windows Node.
- The native Windows ACL test covers inheritance, credential reads and Everyone rejection.
- Typechecks passed in gate:quick. The gate selected gate:all and failed only in
  apps/server/src/mcp/runProcesses.test.ts (8 failures, including absent lsof).
  The isolated rerun and origin/dev 8b7249394 baseline reproduce all 8 failures.
- macOS and native Linux are not available on this machine.
- A full native Windows run was attempted in isolated Core/component clones.
  It did not finish npm ci; the test process tree was stopped. Full Windows service
  startup is not verified. Native Windows bootstrap and ACL tests pass separately.
- The final WSL run passed the added service-health and peer-readiness gates.
  All 13 original configuration/secret files match the pre-change backup.

## Knowledge updated

- docs/kb/deploy.md
- docs/kb/data-auth.md

## Data preservation

The existing state backup is
/home/Nikolay/.local/share/sislexa/backups/pre-cross-platform-20261203.
No credential rotation, source deletion, commit or push was performed.
