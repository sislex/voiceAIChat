---
title: agent-update-progress
date: 2026-12-17
machine: 192-168-1-5
author: sislex
---

# agent-update-progress

Core now skips current versions and sends the served bundle digest over the
existing agent socket to handoff-capable workers. Owner polling and live
machine lists share the latest attempt, including reported rollback reasons.
See [machine updates](../machines.md#установка-и-обновление-агента-одна-команда-на-ос).
The pinned agent emits outcomes only. Phase reporting and rendering ship
with the Agent and Core UI owners.
