---
title: windows-full-stand
date: 2026-12-07
machine: desktop-qg5vao1
author: Nikolay.Tola
---

# windows-full-stand

## Changes

- Added shell-free Windows npm/npx startup, Windows process-tree shutdown, private directory ACL handling and failed-start cleanup to the local stand launcher.
- Commissioned an isolated native Windows full stand with PostgreSQL 17.12 and the existing Model API credentials. Credentials remain outside tracked files.
- Fixed contract file URL conversion in the Billing and Analytics owner checkouts.

## Verified

- All 23 stand processes started; stop reported 0/23 and restart succeeded.
- Full UI and Core health returned HTTP 200; admin login, session and machines API returned HTTP 200.
- Chromium launched successfully using the browser runner's installed Playwright.
- Three launcher argument tests and syntax/diff checks passed.

## Knowledge

- docs/kb/deploy.md: native Windows launcher behavior and dependency compatibility boundary.

## Remaining validation and limitations

- Quick gate is blocked by its existing Windows subprocess invocation: spawnSync npm ENOENT.
- Web Reader panel was disconnected; interactive UI acceptance has not been performed.
- Owner dependencies still need published Windows-compatible shared/runtime versions; this machine uses local overlays restored by its private setup helper.
- Model API access retains its documented tool callback restrictions.
- The KB index generator drops metadata from CRLF documents on Windows. Its unrelated generated changes were reverted.
- No task commits or pushes were performed.
