---
title: storage-merge-activity
date: 2026-12-16
machine: 192-168-1-5
author: sislex
---

# storage-merge-activity

Core now checks the same eight active merge statuses as the unique index
before moving machine storage. A decision_required run waits for a decision
and holds no migration lock. Regression tests cover a completed task and
each active status.

See [Default machine storage and migration](../machines.md#default-machine-storage-and-migration).
