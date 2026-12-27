---
title: roles-contract
date: 2026-12-27
machine: 192-168-1-5
author: sislex
---

# roles-contract

## Changes

Added the read-only role plan contract, parsers, scheduling waves and persisted
conversation and stage fields. Turn execution is unchanged.

## Verified behavior

System capabilities advertise rolesMode only when VC_ROLES_MODE is enabled.
The conversation PATCH rejects disabled roles before applying other edits.

## Topics

- llm and shared describe the role contract and scheduling.
- protocol and server-internals cover capability discovery and admission.
- data-auth and deploy cover migrations and the environment switch.
- testing-operations lists the focused regression checks.

Reviewed the tracked areas after the implementation commit with the strict KB check.
