---
title: sm79-stand-startup
date: 2026-12-06
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# sm79-stand-startup

## Changes

Added dependency installation and persisted startup diagnostics to the detached
project preview supervisor. Status checks recognize external HTTP listeners
without a saved process record. User stand replies preserve installation phase,
exit code and bounded log output.

## Verified behavior

Real fresh clones of the published Vite/React and Astro templates install and
reach running with HTTP 200 on ephemeral ports. The supervisor tests also cover
unchanged dependencies, lockfile changes, install failures and external adoption.

## Documentation

Updated docs/kb/server-internals.md, Project preview stands. The paired Make
change updates project-mode documentation and displays the extended replies.

## Delivery

Requires the paired Make UI/contracts change on SM-79. No production deployment.
