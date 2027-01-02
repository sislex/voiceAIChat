---
title: task-vitest-shells
date: 2027-01-02
machine: macmini-m5
author: voicechat-ci
---

# task-vitest-shells

## Changes

Fixed task chat Vitest discovery and tested bash, zsh, sh and dash.

## Findings

Unmatched globs abort zsh discovery. A conditional worker count does
not supply a literal limit. Failed budget discovery must preserve the command.

## Knowledge base

- llm.md, Dynamic Vitest limits in task conversations

## Follow-up

Owner review before merge.
