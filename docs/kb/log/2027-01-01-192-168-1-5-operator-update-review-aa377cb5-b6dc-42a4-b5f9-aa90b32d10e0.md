---
title: operator-update-review
date: 2027-01-01
machine: 192-168-1-5
author: voicechat-ci
---

# operator-update-review

## Review of SISL-1138

Checked the affected topic areas against 906da3c07. The server wiring adds an
operator callback. The other services using this entry point keep their existing
contracts. The Compose pin for Kanban 0.2.128 is recorded in deploy.md.

## Updated topics

The machines, data-auth, protocol, shared and features/kb-usage fragments
document the ownership check, busy states, version fields and rehearsal policy.
