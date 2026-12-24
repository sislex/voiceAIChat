---
title: lab-machine-rehearsal
date: 2026-12-25
machine: 192-168-1-5
author: sislex
---

# lab-machine-rehearsal

## Changes

- Simulate remote mutations and restrict both shell tools to the explicit non-production variant target.
- Record simulated calls in laboratory results and test the MCP route with a stub agent.

## Findings

- The turn passes the conversation ID to remote MCP. Its selected agent may be the operator default even when the variant has no execution target.

## Documentation

- docs/kb/server-internals.md — Laboratory rehearsal
