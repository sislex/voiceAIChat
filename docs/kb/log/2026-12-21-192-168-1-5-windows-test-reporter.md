---
title: windows-test-reporter
date: 2026-12-21
machine: 192-168-1-5
author: sislex
---

# windows-test-reporter

The Node adapter in `scripts/test-files.mjs` now passes a module-relative file
URL to `--test-reporter`. A regression test checks the argument passed to Node.
The development gate section in `docs/kb/testing-operations.md` describes
Windows drive handling, space encoding and failure reporting.
