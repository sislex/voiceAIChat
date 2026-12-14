---
title: preflight-nested-repos
date: 2026-12-10
machine: desktop-qg5vao1
author: Nikolay.Tola
---

# Nested-repository preflight recovery

## Completed

- Repaired the linked `core` worktree registration after its manual relocation to `Copy/core` on ПК.
- Moved `core` with `git worktree move` and moved the standalone `core-ui` repository into `release-work-preserved`, a sibling of the shared checkout. Preserved HEADs `471a8ee9cb75a490433f2e91872b2c49f643ad36` and `0641e6f805f7dbb05f199ff8c1ac9a0631944747`, repository files and existing stash history.
- Verified a clean shared checkout on `dev`, successful fetch and fast-forward check, and HEAD equality with `origin/dev` at `fe99257b38a0cea78e52e40717e9bfa3594477f7`.

## Verified findings

- The preflight stash can leave nested repositories untracked and create an empty stash. Renaming their parent within the shared checkout does not fix this.
- Manual movement of a linked worktree left its registration pointing to the missing old directory; repair followed by Git-managed movement resolved it.
- Absolute workspace dependency links in the preserved `core-ui/node_modules` still refer to the former `.release-work/core-ui` path.

## Updated topic

- docs/kb/features/task-preparation.md, nested repositories blocking shared-copy preflight.

## Remaining work

- Restore workspace dependency links before running the preserved Core UI copy.
- A new application-level preflight has not been triggered; its underlying Git conditions were verified directly.
- Documentation commit and push require user approval.
