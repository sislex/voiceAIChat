---
title: preview-install-diagnostics
date: 2026-12-12
machine: mac
author: voicechat-ci
---

# preview-install-diagnostics

## Verification

Reviewed all changes since server-internals.md's checked SHA (491d226c3) in its
configured areas: the preview npm diagnostics fix and the Codex catalog test
expectation update. The catalog description remains accurate; the preview
section now documents explicit npm logging and the regression scenarios.

## Findings

Inherited npm_config_loglevel=silent suppresses install error output. Preview
installs now pass --loglevel=error, including command gate and machine policy
checks. The test covers lifecycle and invalid-lockfile errors under silent
configuration; only the delayed lifecycle failure requires observing installing.

## Updated topic

- docs/kb/server-internals.md#project-preview-stands

## Validation

The topic no longer appears in kb:check --strict diagnostics. The remaining
14 stale topics are the same pre-existing topics exempted by the workflow's
scoped check. No implementation or test changes were needed for this repair.
