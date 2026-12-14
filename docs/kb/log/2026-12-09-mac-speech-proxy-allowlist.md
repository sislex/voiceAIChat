---
title: speech-proxy-allowlist
date: 2026-12-09
machine: mac
author: sislex
---

# speech-proxy-allowlist

## Changes

- Restrict speech proxy methods, paths and transports using the Voice contracts; deny runner administration with HTTP 403 before contacting upstream.
- Cover permitted speech operations, denied mutations, encoded paths and consumer operation errors with integration tests.

## Verified findings

- Remote speech clients reject forbidden model/voice operations as ordinary errors.
- ModelDownloadManager catches download rejection and emits stt.downloadError without reporting completion.
- Runner bases accept operator-configured HTTP or HTTPS addresses; removed the contradictory HTTPS-only statement.

## Documentation

- docs/kb/stt-tts.md, Speech API proxy.
- docs/kb/protocol.md and docs/kb/server-internals.md: reconciled the public
  allowlist/error contract, admission order and private-network runner support.
  Since their previous checked commit, their code areas changed only in
  speechRunner.ts and its adjacent tests. Updated both checked markers after
  reviewing those changes; the remaining five stale topics predate this task.

## Remaining work

- None.
