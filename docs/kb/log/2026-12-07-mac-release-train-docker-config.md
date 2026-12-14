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

## Workflow KB repair

The development task gate passed all 101 tests, but the scoped strict KB check
reported testing-operations.md. Reviewed both commits since its checked marker:
the baseline changes only Make/Kanban image pins in docker-compose.yml; the task
adds Docker configuration handling and fixture coverage. Documented that coverage
in testing-operations.md, touched the topic, and regenerated the index. The
focused temporary Docker config run passes all 18 cases.

## Remaining work

The supervisor reruns the full workflow check.
