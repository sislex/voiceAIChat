---
title: web-request-contract
date: 2027-01-02
machine: macmini-m5
author: voicechat-ci
---

# web-request-contract

Core now validates and previews Web query and body formats, checks credentials
against published user messages in the same conversation and renews consent
after a restart. See the Web request fields and renewed consent section in
`docs/kb/llm.md` and the schema fixture in `apps/server/src/mcp/webRequest.test.ts`.
