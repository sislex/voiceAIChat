---
title: web-consent-review
date: 2027-01-02
machine: macmini-m5
author: voicechat-ci
---

# Web consent review

Reviewed the preview changes in 62dd3140b against machines and server-internals.
The machine authorization path is unchanged. The server-internals fragment
documents how the masked preview differs from the original request used for
approval matching. For features/ci-runner, 8477662a7 only updates the Kanban
image default in docker-compose.yml within the tracked paths.
