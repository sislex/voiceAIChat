---
title: context-quality-review
date: 2026-12-25
machine: 192-168-1-5
author: voicechat-ci
---

# Context quality and KB verification

Reviewed the changed paths from each topic's previous checked revision through
`b54e00d7f`. Updated the contract, storage, runner and operations notes where
the behavior changed. The other topics share tracked files with these changes.

| Topic | Evidence |
| --- | --- |
| admin-app.md | routes/lab.ts checks paid starts against the estimate |
| agent-api-access.md | server.ts registers lab and snapshot services without changing model token access |
| architecture.md | turns.ts captures per-attempt context in Core |
| clients.md | config.ts adds server-side retention and budget settings |
| conventions.md | package.json updates the Core UI pin without changing gate commands |
| conversation-groups.md | ChatRepo reads owned turns without changing group membership |
| data-auth.md | schema.ts, ownership.ts and snapshot-exclude.txt separate retained evidence from usage summaries |
| deploy.md | config.ts defines snapshot and turn defaults |
| features/ci-runner.md | remoteBashMcp.ts binds descriptions and lab effects, leaving CI usage separate |
| features/feature-preview.md | database.ts adds turn and lab migrations outside preview management |
| features/kanban-assistant.md | session.ts validates dispatch options for chat turns |
| features/kb-usage.md | kbMcp.ts and knowledge/src/mcp.ts resolve descriptions at tool registration |
| features/llm-runners.md | llm/sinks.ts preserves session cost and latest input |
| features/make-browser.md | turns.ts observes child usage in flowClient |
| features/manual-qa.md | schema.ts adds Studio tables without changing manual QA state |
| features/merge-runner.md | turns.ts captures chat attempts independently of merge execution |
| features/playwright-reader.md | routes/rest.ts adds conversation diagnostics outside the reader bridge |
| features/project-knowledge-base.md | standAgent.ts detects minimal stands and releaseMcp.ts locates ready versions |
| features/qa-stage-runs.md | database.ts backfills Studio usage independently of QA runs |
| features/releases.md | protocol.ts adds dispatch inputs outside release messages |
| features/task-autopilot.md | schema.ts keeps Studio usage separate from task transitions |
| features/task-preparation.md | server.ts adds lab registration without changing brief preparation |
| image-retouch.md | chat.ts adds attempt storage outside image admission |
| llm.md | turns.ts observes normalized usage and retained history |
| machines.md | remoteBashMcp.ts separates lab write registration from file handling |
| projects.md | prompt.ts reports retained history without changing project binding |
| protocol.md | routes/rest.ts and routes/lab.ts expose context reports and budget checks |
| shared.md | index.ts exports contextQuality and turnSnapshot carries optional observations |
| stt-runner.md | server.ts changes leave the STT runner API intact |
| stt-tts.md | ttsSession.ts queues synthesis and modelTokens.ts reads speech socket credentials |
| testing-operations.md | watchdog.sh rechecks service identity and state |
| tts-runner.md | config.ts and session.ts preserve the runner resource protocol |
| ui.md | protocol.ts adds optional dispatch and REST returns diagnostics without requiring client changes |
