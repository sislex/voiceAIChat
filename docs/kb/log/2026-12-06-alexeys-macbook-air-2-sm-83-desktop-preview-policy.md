---
title: sm-83-desktop-preview-policy
date: 2026-12-06
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# sm-83-desktop-preview-policy

## Changes

Added the restrictive x-sislexa-make-desktop HTTP/WS contract. Owned Make
conversations retain a persistent panel-only policy after disconnect. Turns
ignore saved Reader bindings; openStandWindow refuses before runner startup.

## Verified findings

Make's UI-only popup restrictions did not cover Core's openStandWindow callback
or makeBrowserSession selection. Paired Make handles desktop_preview_only by
focusing the native panel, while explicit separate-window tools return the error.

## Knowledge topic

Updated features/make-browser.md. The header grants no capability and cannot
mark a foreign or non-Make conversation.

## Validation

Added policy HTTP/ownership tests and a turn-routing regression with an existing
Chromium binding, plus a real Core RPC regression proving window refusal before
runner startup. Rebased onto current origin/dev and preserved its machine window
preparation and recovery paths; desktop policy precedes both. Rebuilt better-sqlite3 after installing dependencies without
lifecycle scripts. On current dev, gate:fast passed server typecheck, 2692 server
tests (55 skipped), server build, Knowledge typecheck and 26 Knowledge tests,
then reached the remote tool's 300-second timeout at Knowledge build. The
remaining `npm run -w @voicechat/knowledge build` passed separately. The aggregate
command timed out; every selected check has a successful result. Its log is
retained in `.git/sm-83-gate-fast-dev-4.log`.
