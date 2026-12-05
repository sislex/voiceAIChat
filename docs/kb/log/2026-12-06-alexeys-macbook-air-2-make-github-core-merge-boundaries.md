---
title: make-github-core-merge-boundaries
date: 2026-12-06
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# make-github-core-merge-boundaries

## Verified changes

Reviewed merge b9f285e222f79011cb3256065eaf263f19a8048f against origin/dev.
Core runtime paths are unchanged since a2e03f5c; the intervening changes are KB updates.

## Evidence and topics

projects: db/repos/chat.ts and makeBridge/localCore.ts establish empty conversation allocation and null project scope; github/service.ts requires machine write access.
data-auth: db/repos/github.ts, db/schema.ts and github/service.ts establish conversation-backed storage, shared quotas and the non-atomic remote-create/local-save recovery boundary.
protocol: makeBridge/coreRpc.ts, localCore.ts and shared/src/github.ts establish input validation, 409 versus 503 availability errors and the html default.
deploy: docker-compose.yml forwards GitHub App settings; db/ownership.ts and scripts/prod/snapshot-exclude.txt both exclude the new secret table.
server-internals: makeBridge/proxy.ts and the tracked file inventory establish the Make owner boundary. Existing project-mode documentation now routes repository and storage questions to the verified Core topics.

## Validation and limits

All five topics were touched at the merge SHA. git diff --check, kb:index,
kb:check --strict and gate:quick -- --base HEAD passed for this documentation change.
The short touch argument deploy collided with a directory; retrying with the exact docs/kb/deploy.md path succeeded.
No code changes, commit, push or release were performed. Existing service tests were reviewed, not rerun.

Make-owner REST create/publish/operations/push/git-status, export filtering,
read-only workshop transition, template server and make_publish_site are not
implemented in this Core checkout and remain unverified here. The broad Make
backend gap is therefore closed only for the Core contract, not claimed as
end-to-end acceptance. Stand-window behavior is unchanged by this diff.
