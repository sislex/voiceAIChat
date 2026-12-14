---
title: tool-conversation-file-layout
date: 2026-12-12
machine: mac
author: alexeyrozhnov
---

# Tool spaces and conversation folders

Implemented Core-owned conversation folder mappings, persisted filename reservations,
historical URL aliases and restartable migration. New attachment and application
writes use tool spaces without date folders. The conversation storage response
lists only its folder; rename and deletion operate on that folder.

Storage supports space ACLs, not folder ACLs. Migration reports and retains
shared legacy spaces instead of widening grants. Streaming migration temporarily
uses quota for the destination copy and pauses safely if quota is insufficient.
These constraints and report mode are documented in the existing
`server-internals#core-file-storage` and
`protocol#core-file-storage-and-chat-settings` sections.

Focused tests cover independent coordinators, duplicate names, folder rename,
partial rename recovery, scoped listing/deletion, Make/custom applications,
migration collisions, restart after copy/delete, old links, thumbnails and
retained shares. The HTTP test restarts Core with a legacy space and verifies
the startup migration and historical download URL.
