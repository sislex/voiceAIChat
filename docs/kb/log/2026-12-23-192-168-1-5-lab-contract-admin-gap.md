---
title: lab-contract-admin-gap
date: 2026-12-23
machine: 192-168-1-5
author: sislex
---

# lab-contract-admin-gap

## Verified scope

Extended the existing `docs/kb/admin-app.md` with a searchable laboratory entry,
response nesting, validation errors and comparison semantics. No application code
changed; `git diff origin/dev HEAD` was empty at merge SHA
`37e70e95961a7fe4e674772d7ce8f4870a4d1a49`.

## Evidence

Reviewed `packages/shared/src/lab.ts`, its export in `packages/shared/src/index.ts`
and `apps/server/src/routes/lab.ts`. Detail uses `experiment.spec` and
`runs[].result`; log uses `run` and `messages[].activity`. Existing execution notes
remain in `server-internals.md` and are linked, not rewritten.

## Verification limits

The supplied checkout is Core. Installed Core UI 1.5.134 is a compiled artifact
from `aa32dc65578890121cbab105fd6f01cf3eadaf1d`; its release metadata requires
Shared 0.1.56, but neither owner source nor that Shared archive was inspected.
Search of its web/renderer artifacts found no `/api/lab/experiments` or
`context/lab` strings. Screen routes, DOM behavior and missing lab types in that
archive remain unverified and were not asserted as implemented behavior.

`kb:check --strict` reports exactly the 30 pre-existing stale topics named in the
run warning; `admin-app` is fresh. Their checked markers were left unchanged.
`gate:quick -- --base 37e70e95961a7fe4e674772d7ce8f4870a4d1a49` passed with
no application checks selected for these documentation-only changes.
