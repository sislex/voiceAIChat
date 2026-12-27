---
title: dispatcher-model-review
date: 2026-12-27
machine: macmini-m5
author: voicechat-ci
---

# Dispatcher model review

Reviewed the routing changes in 708a7c6be against the tracked areas of architecture,
llm and shared. The dispatcher model is independent of the answer model. Both routing
paths preserve the user's choice and keep scenario preferences in the mode data.

Added fragments and review records for all three topics. After origin/dev advanced,
the workflow's comparison against the target also covered conversation-groups, features/kb-usage, features/llm-runners, features/playwright-reader, features/releases, image-retouch, machines, projects, protocol, stt-runner, testing-operations, tts-runner, ui.
Reviewed the tracked changes on the task branch and recorded those checks separately.
