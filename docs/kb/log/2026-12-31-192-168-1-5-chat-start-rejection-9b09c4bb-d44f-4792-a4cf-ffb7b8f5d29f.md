---
title: chat-start-rejection
date: 2026-12-31
machine: 192-168-1-5
author: sislex
---

# chat-start-rejection

Persisted chat admission refusals separately from prompts and the queue.
The existing reply retry flow can resubmit the original message without
creating a model branch. See the server-internals fragment on start refusals.
