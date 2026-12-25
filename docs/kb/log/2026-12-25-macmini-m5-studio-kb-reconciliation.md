---
title: studio-kb-reconciliation
date: 2026-12-25
machine: macmini-m5
author: voicechat-ci
---

# studio-kb-reconciliation

## SISL-1024 review at 97cfd5698

Reviewed tracked paths from each topic's previous checked revision. The
Studio change crosses several broad areas through the schema, route
registration, chat repository and turn assembly.

### Updated behavior

- protocol and shared — `routes/studioKnowledge.ts`, `routes/studioExperience.ts`
  and the `studioLearning.ts` export define scoped reads, versioned writes,
  correction links and attempt reports. `studioItemCard.ts` describes card history.
- data-auth — `db/schema.ts`, `db/ownership.ts`, both repository methods and
  `scripts/prod/snapshot-exclude.txt` establish ownership, cascades and exclusions.
- projects and features/project-knowledge-base — active membership and owner
  checks protect publication. `kb/kbMcp.ts` resolves mode capabilities separately.
- llm and features/kb-usage — `turns.ts` adds optional defaults after KB
  accounting and updates the revision. `turnStages.ts` preserves retry identity.

### Other tracked areas

- agent-api-access, stt-runner and tts-runner — `server.ts` adds Lab and
  snapshot handling. Session dispatch validation and Lab limits leave the
  API token and speech transports intact.
- architecture and clients — the Core UI pin, catalog observation and
  server cleanup do not move distribution or service boundaries.
- conventions — the Core UI dependency update leaves gate scripts unchanged.
- conversation-groups and image-retouch — ChatRepo reads stage metadata and
  links user messages. No changes to group membership or image mutation.
- features/ci-runner, features/merge-runner and features/releases —
  `db/database.ts` migrates Lab and stage metadata. Turn dispatch and
  built-in tool descriptions do not change the runner state machines.
- features/feature-preview — the database upgrade adds Studio backfill and
  Lab indexes without changing preview provisioning.
- features/manual-qa, features/qa-stage-runs, features/task-autopilot and
  features/task-preparation — stage and snapshot DDL is separate from task,
  brief and QA tables. The tracked task and QA repositories have no new writes.
- features/kanban-assistant and features/make-browser — workspace prompt
  defaults leave board tool flags and Make browser bindings unchanged.
- features/playwright-reader — REST changes concern modes and Studio.
  The removed IPC channel was Make's comment addition.
- features/llm-runners — `llm/catalogSize.ts` retains tool schemas and
  `llm/sinks.ts` reports context input without changing runner endpoints.
- machines and ui — shared mode revision storage and new route registrations
  preserve machine grants and UI distribution.
- testing-operations — the snapshot exclusion list gained two sensitive tables.
  No gate command or test selection rule changed.
