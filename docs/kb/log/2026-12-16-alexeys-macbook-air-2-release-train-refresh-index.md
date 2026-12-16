---
title: release-train-refresh-index
date: 2026-12-16
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# release-train-refresh-index

## Core pin refresh

Before the Core gate, the release train regenerates the KB index when it is
the only conflicted file. Other conflicts and generator failures abort the
rebase. Temporary Git fixtures cover resume and publication counts.

Documented in [deploy.md](../deploy.md).
