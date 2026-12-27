---
title: studio-usage-review
date: 2026-12-27
machine: macmini-m5
author: voicechat-ci
---

# studio-usage-review

## Review scope

Reviewed the areas flagged by the strict check after the Studio usage change.
The schema and SQLite upgrade add one nullable stage price. The chat repository
retains both cache counters, and Studio reads the auxiliary prices. No CI,
QA, project, group, machine, or release tables changed in this task.

## Evidence by topic

- admin-app.md, shared.md — e455fb1f2, 4cd259852, e8784b6f6
- architecture.md — 1efb77bdd, 264df606c, a68a7cb6f, e455fb1f2, 03ba469ed, 4cd259852, 5c199950a, 99b623cd5, b2b9389e1, 50b1097a9
- conventions.md — a68a7cb6f, 03ba469ed, 99b623cd5, b2b9389e1, 50b1097a9
- conversation-groups.md, features/playwright-reader.md, image-retouch.md, projects.md, ui.md — df9e8c236, e455fb1f2, 4cd259852, e8784b6f6
- data-auth.md, deploy.md, features/ci-runner.md, features/feature-preview.md, features/kanban-assistant.md, features/make-browser.md, features/manual-qa.md, features/merge-runner.md, features/qa-stage-runs.md, features/task-autopilot.md, features/task-preparation.md, server-internals.md — df9e8c236
- features/kb-usage.md — df9e8c236, 8f3832f1e
- features/llm-runners.md — 264df606c, e455fb1f2
- features/releases.md — df9e8c236, b2b9389e1
- machines.md — df9e8c236, 4cd259852
- protocol.md — e455fb1f2, 4cd259852
- stt-runner.md, tts-runner.md — b2b9389e1
- stt-tts.md — e455fb1f2
- testing-operations.md — a68a7cb6f, e455fb1f2, 03ba469ed, 4cd259852, e8784b6f6, 99b623cd5, b2b9389e1, 50b1097a9

## Shared area checks

- The model catalog maps Opus and Sonnet aliases to 5.6. Lab keeps previous
  model IDs for saved experiments. The settings reader normalizes legacy
  selections, and the turn handler requires a selected model. The dispatcher
  default is GPT-6 Luna. Server tests use a Sonnet fixture in chosenModel.setup.ts.
- The Compose pin affects Make. The speech services retain their existing images.
  The package pins include Make 1.8.52 and Core UI 1.5.157.
- Lab rehearsal read permissions cover board and stand queries. The operator
  component token check defaults to 60 days. These changes leave Studio storage
  and KB usage telemetry separate.

## Documentation

- docs/kb/data-auth.md and docs/kb/server-internals.md via topic fragments.
- docs/kb/llm.md via the original task fragment.
