---
title: release-train-workspace-cleanup
date: 2026-12-03
machine: alexeys-macbook-air-2
author: voicechat-ci
---

# release-train-workspace-cleanup

## Review

Reviewed the release-train cleanup implementation and regression test in
8541a176f. Updated the existing deployment and testing topics, then refreshed
their review markers with the configured KB CLI.

For testing-operations, reviewed the changes since a8b37746: the release-train
implementation/tests, writable copies in application-frontend.test.mjs, and
Compose image SHA updates. No other files in that topic's areas changed.

## Verified behavior

Completed trains remove their workspace but retain the JSON journal. Failed
workspaces survive for resume; a successful execution removes unlocked failed
workspaces whose journal mtime is more than 48 hours old. The regression covers
the boundary and locked, running, malformed and missing journals.

## Topics

- docs/kb/deploy.md#release-train-execution-c01
- docs/kb/testing-operations.md#browser-temporary-paths-and-release-verification
- docs/kb/testing-operations.md#deployment-failure-regression-checks

## Follow-up review after origin/dev advanced

The scoped check no longer exempted architecture, conventions, releases, STT and
TTS because the newer origin/dev pins differ from this task's pinned base.
Reviewed every affected area since a8b37746 (architecture/releases/STT/TTS) and
bcf33d616 (conventions). The complete net source diff is limited to package.json
(Agent 0.25.0 to 0.26.2 and Core UI 1.5.67 to 1.5.69 immutable archive pins) and
docker-compose.yml (Make, Playwright Reader/browser-runner and Kanban image SHAs).
No gate settings, TypeScript settings, Core contracts, Voice clients or Voice
Compose settings changed. The Dockerfile still configures three npm fetch
retries with 10–60 second backoff as documented. Existing topic behavior remains
accurate; their review markers were refreshed after this comparison.

## Validation

The focused cleanup test passed (1/1). The supervisor's supplied task-gate
receipt passed all 81 tests with exit code 0. KB index generation and diff
whitespace checks passed. The strict KB check no longer lists either affected
topic. After the follow-up review, it lists only
features/project-knowledge-base.md, which the latest supervisor output explicitly
exempts as pre-existing. The five newly blocking topics are no longer stale.
The workflow will rerun the authoritative scoped check.
