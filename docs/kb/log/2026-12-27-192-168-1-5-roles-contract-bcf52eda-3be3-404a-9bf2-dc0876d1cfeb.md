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

## Topic

- docs/kb/llm.md (Role processing contract)
