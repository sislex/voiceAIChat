---
title: make-windows-git-command
date: 2026-12-08
machine: desktop-qg5vao1
author: Nikolay.Tola
---

# make-windows-git-command

## Changes

- Transfer the fixed preview/check program as gzip + base64 through a short Node bootstrap.
- Compare the Git root and stand folder by directory identity, allowing Windows path separator differences while still rejecting repository subfolders.
- Add a real Bash regression for folder checks and exercise Git operations in a folder containing spaces and quotes.

## Verified evidence

- The original Windows check reproduced Bash line 93 unmatched-quote failure, mapped by Core to machine_unavailable.
- After the transport fix the Git regression exposed a second not_a_repository error from string comparison of Windows paths; directory identity fixes it.
- Seven targeted tests passed, including containment, Git status/branch/commit, read-only access and shell quoting.
- Core typecheck (also its build command) and Knowledge typecheck/build passed.

## Knowledge topic

- docs/kb/server-internals.md#user-stands-make-stands-library

## Validation limits

- Quick gate cannot spawn npm on this Windows machine (spawnSync npm ENOENT).
- The broader two-file preview/stand suite is not green on Windows: lifecycle tests encounter HOME/state-path assumptions, process-group stopping, exit/installation assertions and timeouts. Test supervisor trees were stopped explicitly.
- Live Core has not been deployed; the Make UI result remains unverified against the patch.
- kb touch did not recognize CRLF frontmatter; checked metadata was updated explicitly. kb index ran, but its unrelated metadata corruption in the generated index was discarded.
