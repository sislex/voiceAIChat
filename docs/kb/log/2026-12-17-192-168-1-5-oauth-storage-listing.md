---
title: OAuth Storage listing in the chat upload test
date: 2026-12-17
machine: 192-168-1-5
author: voicechat-ci
---

# OAuth Storage listing in the chat upload test

The OAuth integration test now lists only saved files matching the requested
prefix. Returning a placeholder before PUT made the conversation folder
appear occupied and triggered HTTP 409. Both OAuth integration cases pass.

See [Core file storage](../server-internals.md#core-file-storage).
