---
title: chat-storage-kb-review
date: 2026-12-12
machine: mac
author: voicechat-ci
---

# chat-storage-kb-review

## Review against tracked areas

Compared each topic's checked revision with the working branch. The strict check
reported 28 topics, including changes to shared entry points.

- Architecture, clients, machines, projects and UI. In `turns.ts` the file grant
  suppresses workspace assembly. Other machine and project bindings stay intact.
- LLM, LLM runners, protocol and shared. Checked `llm.ts`, `remoteClient.ts`,
  `modelRunner.ts`, `inlineAttachments.ts` and the turn payload for capability
  negotiation, transit and the two separate attachment paths.
- Data/auth and KB usage. `server.ts` scopes Storage uploads to the conversation.
  The file-only inventory in `historyMcp.ts` does not register KB or history search.
- Agent API access and Make browser. The queue changes in `protocol.ts`,
  `session.ts`, `db/repos/chat.ts` and `routes/rest.ts` do not alter API token
  scopes or Make browser bindings. The attachment path excludes Make.
- CI runner, manual QA, QA stage runs, releases and task preparation. The
  `server.ts` diff wires Storage into chat and leaves Kanban RPC and tables intact.
  Merge runner and Kanban assistant also track `turns.ts`. File-only turns do
  not attach board tools or change merge execution.
- Conversation groups, Playwright Reader and image retouch. The shared type
  change adds a Codex catalog entry. It does not change grouping, browser
  targets or retouch admission.
- STT runner and TTS runner. Compose changes update image pins. Session queue
  handling and Core Storage wiring leave the speech transports unchanged.
  STT/TTS also tracks `public-build.mjs`, where external Storage selects only
  the file services and Core storage configuration.
- Conventions and testing operations. Checked package scripts, owner pins,
  dev-stand process handling, minimal listener recovery, external Storage,
  system browser preparation and nested test diagnostics. The task gate
  interface remains unchanged.

The CI follow-up commit tracked SQLite WAL and shared-memory files from an
interrupted integration test. Moved those two files to local ignored artifacts.
