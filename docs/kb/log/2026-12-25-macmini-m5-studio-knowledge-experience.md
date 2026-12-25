---
title: studio-knowledge-experience
date: 2026-12-25
machine: macmini-m5
author: unknown
---

# studio-knowledge-experience

## Changes

Added versioned Studio knowledge, consent-based publication, attempt statistics,
correction links and budgeted analysis candidates in Core.

## Evidence

- `db/repos/kb.ts` scopes revisions before content matching.
- `db/repos/chat.ts` uses the unique stage journal and Lab verdicts.
- `turnStages.ts` attributes tools to the current model attempt.
- `routes/studioKnowledge.test.ts` and `routes/studioExperience.test.ts`
  exercise access, revision, delivery and verification rules.

## Documentation

Updated `docs/kb/server-internals.md` alongside Studio item usage.
