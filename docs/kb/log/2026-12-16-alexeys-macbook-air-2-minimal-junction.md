---
title: minimal-junction
date: 2026-12-16
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# minimal-junction

The minimal CLI now compares real paths to recognize its entry point through
a Windows junction or a directory symlink. Previously, a linked path could
return exit code 0 without printing the stand status.

The regression test in `scripts/minimal.test.mjs` checks for a single status
line on both paths and silent imports with missing or unresolvable argv[1].
The symlink case reproduced the failure on macOS and passed after the fix.

See [Public minimal build](../deploy.md#public-minimal-build-sislexa-by).
