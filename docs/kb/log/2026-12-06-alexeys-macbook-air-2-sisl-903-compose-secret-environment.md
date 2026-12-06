---
title: sisl-903-compose-secret-environment
date: 2026-12-06
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# sisl-903-compose-secret-environment

## Changes

Removed inherited VC credential variables before Compose invocation in the deploy shell and the Python adapter's explicit --deployment mode; routed release-manager config/build through that mode. Ordinary adapter calls retain their credential environment contract. Added child-environment regression tests and real Compose config checks for repeated rotation and an explicit env file.

## Verified findings

The adapter previously overlaid every inherited VC variable on checkout dotenv values. The deploy shell and release-manager also invoked Compose with inherited credentials. Secret filtering must cover all three paths while preserving the authority-fenced Docker function, release metadata and application selection.

## Knowledge topic

- docs/kb/deploy.md (environment variables)

## Validation

- Production environment suite: 77 tests passed, including the 13 Compose adapter tests.
- Release-manager profiles: 4 tests passed.
- bash -n for both changed shell scripts and git diff --check passed.
- gate:fast was attempted twice; the planner expanded scripts/prod changes to gate:all and the MCP calls timed out at 300 seconds. The second log confirmed typecheck exit 0, but no complete gate result was received.
- gate:task -- --base HEAD exited 0 with tests=0; it is not evidence that the required gate passed.

## Remaining work

The complete required gate remains unverified because of the MCP timeout. No production deployment is part of this task.

## Project-gate KB repair

The supervisor's task gate passed, then its scoped KB check reported releases and testing-operations as stale. Reviewed their areas and changes since 7c68c494e: the deploy credential isolation and tests, plus existing owner image/archive pin updates. Updated the existing release and deployment-regression sections and refreshed both checked markers. The focused Compose suite passed all 13 tests again. This repair changes documentation only; the supervisor owns the full workflow rerun.
