---
title: make-repository-owner-kb-review
date: 2026-12-06
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# make-repository-owner-kb-review

## Review scope

Reviewed the 24 stale topics reported by the owner strict KB check against
Core HEAD a2e03f5c. Compared tracked areas from e97150c24, plus the older
machines marker 7356b3f55 and testing-operations marker d47c9048c.
The source delta is the Agent integration and Make conversation repository support.

## Corrections

- architecture, projects and machines: Make conversation ID authorization,
  conversation-backed repository/audit tables, idempotent empty conversation
  allocation and write-level machine authorization.
- shared, clients and ui: default template html and Agent 0.28.0 / contracts 1.7
  git.result compatibility; Core publishes no UI artifact.
- deploy: Compose forwards GitHub App settings; the new token-bearing table is
  excluded by both snapshot policy sources.
- testing-operations: precise injected regression files and their limits.

## Unchanged domain behavior verified

- conversation-groups, kanban-assistant, kb-usage, manual-qa, merge-runner,
  qa-stage-runs, task-autopilot and task-preparation: the schema delta only adds
  github_make_projects/github_make_audit and their index. Existing group, KB,
  task, preparation, CI and QA tables and domain methods are unchanged.
- make-browser and image-retouch: chat.ts adds makeRepositoryConversation;
  browser binding and attachment/history methods remain unchanged.
- ci-runner and feature-preview: registry.ts adds only the correlated git.result
  branch; CI execution and tunnel/preview routing are unchanged. The schema
  addition does not change run persistence.
- conventions: dependency pins changed; scripts, compiler configuration and
  gate selection did not.
- releases: Compose GitHub environment forwarding and additive schema only;
  release managers, planners and delivery behavior are unchanged.
- stt-runner and tts-runner: Compose changes concern Core GitHub environment
  variables only; Voice services, URLs, tokens and protocols are unchanged.

## Validation boundary

This repair changes documentation only. The workflow reruns the authoritative
owner gate. No production deployment, dependency pinning or release is performed.

