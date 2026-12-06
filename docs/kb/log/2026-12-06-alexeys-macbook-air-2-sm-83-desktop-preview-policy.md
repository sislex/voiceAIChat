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

## Owner KB gate repair

Reviewed all 24 strict-stale topics against the commits in their declared areas.
The SM-83 delta is confined to Desktop policy admission, window creation/recovery
and Make turn routing; unrelated API scopes, Kanban workflows, KB telemetry,
retouch, project identity and voice transport are unchanged. Updated the relevant
architecture, client, access, deployment, LLM, machine and UI descriptions.
Reviewed earlier Make package pins (0ec4ecbb/a6016386), Compose image pins
(7595e727/56aeaaf5), credential shadowing (5c813380), and installed-launcher adapter
resolution (777422ed). Corrected release/testing documentation to preserve
runner-only credentials and use the checkout adapter. Refreshed all reviewed
markers through the configured CLI; no gate or source implementation was changed.
