---
title: gate-kb-index-isolation
date: 2026-12-17
machine: 192-168-1-5
author: sislex
---

# gate-kb-index-isolation

SISL-935 reproduced a dirty README after index generation in a temporary Git repository.
Gate subprocesses now render the index in memory for the gate checkout.
The CLI regression covers a clean checkout, staged and unstaged README edits,
and unrelated user work. See [KB workflow](../kb-workflow.md#как-обновлять).
