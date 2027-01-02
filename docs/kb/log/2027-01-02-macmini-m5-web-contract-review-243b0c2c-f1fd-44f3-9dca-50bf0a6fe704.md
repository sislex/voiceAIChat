---
title: web-contract-review
date: 2027-01-02
machine: macmini-m5
author: voicechat-ci
---

# Web contract review

Reviewed the 14 topics reported by strict checking at `aad9ce628`.
Updated Shared, architecture, data access, server, UI and testing guidance.
The new Chat query only reads user messages for Web credential checks.
It leaves conversation groups, Make browser access and retouch storage unchanged.
Web requests still work without a machine.

The Compose change in `8477662a7` updates only the Kanban image tag.
Speech services and release selection are unchanged. The package pins in
`f00d3d72d` and `aa90f5568` leave development commands and conventions intact.
