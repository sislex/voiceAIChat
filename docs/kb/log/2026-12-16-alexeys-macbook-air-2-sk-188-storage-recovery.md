---
title: sk-188-storage-recovery
date: 2026-12-16
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# sk-188-storage-recovery

Verified SK-188 against dev and the merged Core sources. Documented binding
compatibility in `shared.md`, retry and conflict handling in `machines.md`,
and machine-wide scope, readiness and operator confirmation in `server-internals.md`.
The Core move operates on registered storage through the agent filesystem API.
