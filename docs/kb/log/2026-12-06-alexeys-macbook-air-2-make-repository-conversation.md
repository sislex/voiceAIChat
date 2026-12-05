---
title: make-repository-conversation
date: 2026-12-06
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# make-repository-conversation

## Changes

Added direct Make conversation references to GitHub persistence and authorization,
plus idempotent makeRepositoryConversation RPC. No Core/Kanban project or
synthetic message is created. Conversation secrets cascade on deletion; audit
history and shared creation limits remain. Secret snapshot exclusions include
the new table. Git relay checks write permission and preserves timeout/cwd errors.

## Verification

The GitHub service and table ownership tests passed (21 tests).
The bounded gate:task -- --base HEAD passed. The older gate:fast router selected
gate:all because snapshot-exclude.txt was an unknown path; that run was stopped
and replaced with gate:task, not treated as a successful full gate.
Make validates the paired local contracts independently. Live GitHub/agent
acceptance, dependency pinning and release remain integration work.

## Knowledge topics

Updated data-auth, protocol and server-internals with the direct conversation
contract and persistence behavior.

