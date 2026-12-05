---
title: make-git-core-merge-contract-review
date: 2026-12-06
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# make-git-core-merge-contract-review

## Verified scope

Reviewed HEAD e487779c08a6acc030579fc35dcc467b3da65f78 against origin/dev.
The 40-file delta matches the supplied merge scope. This is the Core owner
checkout; no tracked apps/make or packages/make-contracts implementation exists.

## Evidence by topic

projects: github/service.ts and db/repos/chat.ts confirm owned Make conversation
references, empty allocation and canWriteAgent with the optional project scope.
data-auth: db/repos/github.ts and db/schema.ts confirm separate conversation
bindings, shared quotas, retained audit and replay of saved repository metadata.
protocol: makeBridge/coreRpc.ts and localCore.ts confirm optional RPC validation,
caller-supplied operation keys and distinct 409/503 availability cases.
deploy: docker-compose.yml and github/service.ts confirm App settings and token
key forwarding; db/ownership.ts and scripts/prod/snapshot-exclude.txt agree on
the secret table exclusion.
server-internals: makeBridge/proxy.ts and the tracked inventory establish the
project-mode/data-storage owner boundary; github/service.ts establishes Pages
behavior and the remote-create/local-save recovery gap.

## Gap reconciliation

The earlier project-only GitHub answer is obsolete. All five lookup gaps now
have an explicit Core answer in the existing topics, including a searchable
mapping of requested Make REST routes to the owner module. Full Make operation
resumption, export/read-only transition, templates and make_publish_site remain
unverified here; no implementation claim was inferred from the task plan.
The stand-window contract is unaffected and its service article is unchanged.

## Validation

Ran touch for all five reviewed topics, kb:index, kb:check --strict and
 gate:quick -- --base HEAD successfully. git diff --check passed. The quick gate
selected no application checks for documentation-only changes; service tests
were inspected, not rerun. No commit, push or release was performed.
