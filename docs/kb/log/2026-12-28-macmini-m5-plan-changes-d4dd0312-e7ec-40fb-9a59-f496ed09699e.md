---
title: plan-changes
date: 2026-12-28
machine: macmini-m5
author: unknown
---

# Plan changes

Added durable application, rollback and recovery of plan changes to Core.
The operation UUID identifies the plan worktree. Git checks the entire
change set independently of the size of the message preview.

Documented in the data-auth topic under pending role plan storage.
