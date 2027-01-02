---
title: site-update-docker
date: 2027-01-02
machine: macmini-m5
author: unknown
---

# site-update-docker

## Changes

- Added /usr/local/bin to the site build PATH and made Colima optional.
- Covered the Docker Desktop, Colima and cached manifest paths in operator tests.

## Findings

- The updater sets its own PATH. It now uses the same PATH to detect Colima and execute commands.

## Documentation

- docs/kb/server-internals.md (Docker Desktop for site releases)
