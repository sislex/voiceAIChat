---
title: sisl-931-operator-mode
date: 2026-12-16
machine: alexeys-macbook-air-2
author: voicechat-ci
---

# sisl-931-operator-mode

## Operator conversation settings

Reviewed the route and server changes since d36ab0e7f and cc8de4a3b.
The regression in 7495768f6 reloads the stored mode and checks that both
write paths reject Operator after the caller loses admin privileges.

- [Protocol](../protocol.md) covers persistence, authorization and preview.
- [Server internals](../server-internals.md) covers the stored mode,
  instruction selection, project access and confirmations.
