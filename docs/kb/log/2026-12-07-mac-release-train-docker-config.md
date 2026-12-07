---
title: release-train-docker-config
date: 2026-12-07
machine: mac
author: sislex
---

# release-train-docker-config

## Changes

The release train preserves Docker CLI plugins and contexts in its temporary
configuration. Only currentContext is copied from config.json; registry auth
and credential helpers remain isolated. Regression tests cover explicit
DOCKER_CONFIG, the HOME fallback, missing optional files, and cleanup after
login/publication failures.

## Verified knowledge

The previous withDocker implementation created an empty config, hiding plugins
installed under the user's Docker directory and the selected daemon context.

## Updated topic

- docs/kb/deploy.md#release-train-execution-c01

## Remaining work

None.
