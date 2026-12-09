---
title: speech-api-proxy
date: 2026-12-09
machine: mac
author: sislex
---

# speech-api-proxy

## Changes

- Added opt-in Core speech HTTP/WebSocket proxy with models/full token authority,
  tariff checks, streaming transport, limits and content-free owner audit.
- Added healthy speech capabilities to model health and optional discovery in
  minimal dev/Docker startup, preserving explicit speech settings.
- Corrected speech clients to preserve a configured runner URL prefix.
- Added proxy and minimal-build coverage. `npm run gate:fast` passed (exit 0);
  the gate selected its full fallback because of the Compose environment change.

## Verified findings

- Existing speech clients resolved absolute runner paths from the host root,
  losing a Core proxy prefix.
- The pinned Identity authenticator recognizes models scope by the model API
  prefix. Core maps speech authentication to that equivalent authority and
  separately checks the original speech route's tariff.

## Updated topics

- docs/kb/stt-tts.md
- docs/kb/llm.md
- docs/kb/deploy.md
- deploy/public/README.md

## Remaining work

- None for this task.
