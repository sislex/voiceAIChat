---
title: release-653-browser-preflight
date: 2026-12-10
machine: desktop-qg5vao1
author: Nikolay.Tola
---

# Release 0.1.653 browser preparation

- Prepare Chromium before installed-subject owner system suites and share Core's absolute browser cache with every owner process.
- Preserve offline/download-disabled policy and stop before suites on preparation errors.
- Label nested failure markers emitted by tooling fixtures as diagnostic text; structured test reports remain authoritative for retry selection.
- All 40 focused system-gate, browser-preparation and tooling-runner checks pass.
- The full quick-gate attempt passed server tests but failed the vendor-cache and affected-check suites. After moving the unused 1.5.76 archive outside the checkout, a focused rerun passed all 117 tests, including both failed suites and the changed system/tooling suites. Frontend and Core UI artifact verification passed. The ordinary browser gate remains disabled by default; this is not a successful rerun of the complete release gate.
- A real Linux check with an initially empty browser cache downloaded Chromium, launched it, rendered a page and closed successfully. The failed macOS release itself has not been rerun.

Verified behavior is documented in [release preparation](../features/releases.md#system-browser-preparation-and-nested-test-diagnostics).
