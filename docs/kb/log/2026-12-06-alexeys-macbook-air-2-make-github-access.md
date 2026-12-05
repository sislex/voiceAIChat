---
title: make-github-access
date: 2026-12-06
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# make-github-access

## Changes

Implemented GitHub REST metadata/defaults, encrypted persistence, GitHub App
credentials, repository creation, Pages, transactional quotas and token-free
audit. Added validated Make RPCs and the git.run relay through local and remote
MachinesService.

## Verified findings

The additive GitHub port is implemented by LocalMakeCore and validated locally
because the pinned Make contract predates it. Agent request/response envelopes
extend the Shared compatibility contract. Fine-grained read probes do not prove
write permission; PAT delivery leases do not shorten GitHub token lifetime.

## Updated topics

- docs/kb/data-auth.md
- docs/kb/protocol.md
- docs/kb/machines.md
- docs/kb/server-internals.md
- docs/kb/testing-operations.md

## Validation

- Shared and server typechecks pass.
- Focused contracts, service, REST, relay, schema and ownership checks: 74 pass,
  one live PostgreSQL test skipped without VC_TEST_DB_URL.
- `npm run gate:task -- --base HEAD`: exit 0, 253 cases, 27.652 seconds.
- `npm run gate:fast`: attempted twice; the snapshot exclusion manifest selects
  the full fallback, and both remote calls time out at 300 seconds without a
  final result. This required gate remains incomplete. The retained second-run
  log is `artifacts/github-gate-fast.log`.

## Integration boundary

Agent execution, Make UI, released contract archives and deployment remain in
their separate tasks. PostgreSQL DDL conversion is tested; a live PostgreSQL
integration test requires VC_TEST_DB_URL.
