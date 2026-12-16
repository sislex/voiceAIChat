---
title: sisl-939-core-areas
date: 2026-12-16
machine: alexeys-macbook-air-2
author: voicechat-ci
---

# SISL-939 Core documentation review

Reviewed changes from `6e17f208d` through `3637873db` for the four topics
flagged by the scoped project check.

- `features/ci-runner.md` covers the release bridge and operator confirmation guard.
- `features/releases.md` documents local Storage image checks, Git retries and
  the optional Core installation timestamp.
- `stt-runner.md` and `tts-runner.md` share Core server and Compose paths.
  The operator, attachment and release changes leave speech wiring unchanged.
