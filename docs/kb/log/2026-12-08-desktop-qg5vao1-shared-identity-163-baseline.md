---
title: shared-identity-163-baseline
date: 2026-12-08
machine: desktop-qg5vao1
author: Nikolay.Tola
---

# shared-identity-163-baseline

## Changes

- Reviewed Identity 1.6.3 and added its explicit baseline without broadening the recorded compatibility range.
- Aligned Shared workspace and existing legacy chat overrides with published Shared 0.1.45; corrected Identity lock metadata to the pinned archive's minimum Shared 0.1.45.
- Added a negative release regression for unreviewed Identity 1.6.99.

## Verified evidence

- The downloaded pinned Identity archive matches lock integrity and identifies source e652af2d3ca0dcc1fb4e148553a553e8ff57ea2d.
- Published Shared 0.1.45 identifies e5d9748f8aa4c9133fa56963f182ce42d7777225, an ancestor of current Core.
- npm install --package-lock-only --ignore-scripts --strict-peer-deps passed on Windows; clean npm ci --strict-peer-deps passed in an isolated m6 checkout.
- All 11 targeted release and local-stand tests passed on m6, including rejection of an unknown baseline.
- The quick gate's expanded run passed typechecking, tooling and all workspace unit tests, frontend verification and Core UI artifact verification. Shared passed 1345 tests and Server passed 2699 tests.
- kb:check passed on Windows.

## Knowledge

- docs/kb/testing-operations.md#shared-chat-exact-artifact-acceptance-u10

## Remaining verification

- npm run gate:quick -- --base 6337334e30c0ad059669dad8429ffca8a5cd1692 completed with exit 0 on m6, including the expanded browser integration checks. Evidence: artifacts/identity-baseline-gate-retry.log. The earlier attempt reached its 120-second command timeout.
- Release tests package committed HEAD; repeat after the approved commit before production release.
- Windows KB index generation loses CRLF frontmatter titles; its generated index was reverted to preserve unrelated entries.
