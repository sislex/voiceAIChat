---
title: studio-memory-area-review
date: 2026-12-25
machine: macmini-m5
author: voicechat-ci
---

# Studio memory and Lab area review

Reviewed the 29 topics reported by the strict freshness check against changes
in their declared areas through `a7cbda58d`. Shared paths such as the Core
server bootstrap and database schema also triggered reviews of integrations
whose contracts did not change.

- [Persistence](../data-auth.md#user-memory-persistence) and [deployment](../deploy.md#production-database-snapshots-for-stands)
  cover the external deletion journal, startup checks and excluded turn links.
- [REST](../protocol.md#user-memory-rest-api), [architecture](../architecture.md#turn-context-and-make-browser-composition)
  and [model calls](../llm.md) cover memory transitions and replay cleanup.
- [Lab results](../admin-app.md#creation-and-comparison) use solved rate.
  [KB usage](../features/kb-usage.md) distinguishes document change notifications
  from usage tracking.
