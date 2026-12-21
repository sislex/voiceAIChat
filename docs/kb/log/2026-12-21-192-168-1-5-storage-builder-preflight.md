---
title: storage-builder-preflight
date: 2026-12-21
machine: 192-168-1-5
author: sislex
---

# storage-builder-preflight

## Changes

Storage image requests check the launcher and Docker on the authorized build machine
before asking for approval. Operator tests use an isolated PATH with fake executables.

## Findings

Release preflight does not establish access to the build machine's Docker API.
Storage publishing uses Docker Buildx.

## Documentation

- [Operator Make stands](../server-internals.md#operator-make-stands)
