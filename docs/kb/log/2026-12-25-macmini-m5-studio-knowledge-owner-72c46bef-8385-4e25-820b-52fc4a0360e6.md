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
- docs/kb/data-auth.md (remote owners and local cleanup)
- docs/kb/protocol.md (personal write context and integrity errors)

## Strict review after the implementation commit

Compared the 23 flagged topics with their source areas. The branch changed
shared schema and migration files tracked by multiple topics, plus the Studio
route. Five topics had changes only in the base history. Recorded the reviews
against 9bad9f959 and verified the strict check without exclusions.
