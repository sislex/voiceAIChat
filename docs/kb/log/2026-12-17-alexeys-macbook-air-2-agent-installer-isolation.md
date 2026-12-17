---
title: agent-installer-isolation
date: 2026-12-17
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# agent-installer-isolation

Core checks and imports Agent installers only when a public script is requested.
A missing Windows module or a failed import now affects all five downloads with
a generic 503. The process log keeps the diagnostic details. The regression test
checks health before and after the failures.

See [Agent artifact ownership](../machines.md#agent-artifact-ownership).
