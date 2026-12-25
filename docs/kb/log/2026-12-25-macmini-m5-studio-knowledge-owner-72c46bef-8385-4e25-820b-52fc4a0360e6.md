---
title: studio-knowledge-owner
date: 2026-12-25
machine: macmini-m5
author: unknown
---

# studio-knowledge-owner

## Changes

Fixed private Studio writes with remote Identity and optional project context.
Added route and migration regression tests and structured integrity errors.

## Findings

SQLite and PostgreSQL rejected an authenticated remote owner because of a
foreign key to local users. Both engines now retain project integrity and
local deletion cleanup without requiring a local account.

## Documentation

- docs/kb/server-internals.md (Studio knowledge with remote Identity)
