---
title: speech-runner-availability
date: 2026-12-07
machine: mac
author: sislex
---

# speech-runner-availability

## Changes

Added TTS health polling, three-second speech transport deadlines, public retryable outage metadata, and recovery/model regression tests.

## Verified findings

TTS previously had no HTTP deadline or health probe. STT transport errors were reduced to message-only public events. Both paths now preserve outage metadata.

## Knowledge topic

- docs/kb/stt-tts.md#доступность-функций
