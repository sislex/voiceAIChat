---
title: make-frontend-pin
date: 2026-12-16
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# make-frontend-pin

The release train now pins the verified Make frontend archive before the Core
gate. The image and tool pins alone left Core dependencies on the prior release.
The train tests exercise archive composition and a run without Make.

See [Release train execution](../deploy.md#release-train-execution-c01).
