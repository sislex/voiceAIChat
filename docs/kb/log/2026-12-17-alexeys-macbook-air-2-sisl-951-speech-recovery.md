---
title: SISL-951 speech recovery test
date: 2026-12-17
machine: alexeys-macbook-air-2
author: voicechat-ci
---

# SISL-951 speech recovery test

The suite prepares Fastify and SQLite before timing the three capability
requests. Each request refreshes both runner health checks. The final request
verifies that missing Whisper model data leaves TTS available.

Nine runs of the 19 tests in `server.test.ts` passed on m2 in groups of three
with a five-second test timeout.

Updated [server internals](../server-internals.md) and
[testing operations](../testing-operations.md).
