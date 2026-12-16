---
title: release-pre-switch-retry
date: 2026-12-16
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# release-pre-switch-retry

The release wrapper waits for the detached operation to finish preparation. Confirmed failures return exit 78 before service replacement. Deploy and train Git retries wait 20 seconds. See docs/kb/features/releases.md and docs/kb/deploy.md.
