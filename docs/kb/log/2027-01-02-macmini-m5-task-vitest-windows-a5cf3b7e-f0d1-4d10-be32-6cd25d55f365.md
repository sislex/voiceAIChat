---
title: task-vitest-windows
date: 2027-01-02
machine: macmini-m5
author: voicechat-ci
---

# Task Vitest limits on Windows

Skip the POSIX prefix and budget lookup on Windows targets. The platform
comes from the selected machine. See the llm.md fragment on Windows task limits.

All 102 focused tests passed. The fast gate failed in wsAgent.test.ts because
agent-contracts lacks UPDATE_FAILURE_CODES. Reproduced on origin/dev at 1ea0311a1.
