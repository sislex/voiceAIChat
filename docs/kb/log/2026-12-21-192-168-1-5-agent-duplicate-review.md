---
title: agent-duplicate-review
date: 2026-12-21
machine: 192-168-1-5
author: voicechat-ci
---

# agent-duplicate-review

## SISL-999 review at 1cf68d4f6

Compared each topic's tracked paths against its checked revision.

- protocol, shared and server-internals cover the new agent frames in
  agentProtocol.ts, arbitration in registry.ts and proxy close handling.
- data-auth covers the two audit writes in wsAgent.ts and the machine event
  state in db/repos/machines.ts. llm covers the remoteBashMcp.ts list.
- agent-api-access, clients, deploy, kanban-assistant, kb-usage, llm-runners,
  manual-qa, merge-runner, qa-stage-runs and task-preparation share server.ts.
  The change there only adds health to the agent feed. ui also tracks the
  machine event repository. Existing session and screen behavior is unchanged.
- feature-preview and ci-runner share registry.ts and agentProtocol.ts.
  Registration changes leave the command and preview RPCs intact.
- releases, ci-runner, stt-runner and tts-runner track docker-compose.yml.
  Only Make and Kanban image pins changed there. The server.ts feed addition
  leaves release and speech routes unchanged.
- architecture and conventions cover package.json. Make, Make contracts and
  Core UI archives changed without changing scripts or ownership.
- conversation-groups, playwright-reader, projects, make-browser, image-retouch
  and llm track types.ts or db/repos/chat.ts. Changes concern partial conversation
  cost subtotals and their cache. Group, reader, project, image and model
  execution behavior is unchanged. make-browser and image-retouch also share
  the server.ts feed change.
