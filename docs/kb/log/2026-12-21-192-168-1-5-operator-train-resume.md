---
title: operator-train-resume
date: 2026-12-21
machine: 192-168-1-5
author: sislex
---

# operator-train-resume

Added confirmed operator resume on the original build machine and a safe
status response. The launcher job ID and CLI journal UUID are distinct.
The launcher extracts the UUID from the failed branch message and links
each job to at most one retry.

See [operator tools](../features/kb-usage.md) and [release execution](../deploy.md).
Build machines need the updated launcher and Core runner.
