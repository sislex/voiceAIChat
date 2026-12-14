---
title: make-desktop-releases
date: 2026-12-06
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# make-desktop-releases

## Changes

Added authenticated Core Make Desktop release metadata, installer downloads,
version-pinned updater feeds and Shared contracts. The make-desktop owner adds
three-OS release CI, update scheduling, manual unsigned macOS downloads and
first-start recovery warnings.

## Verified knowledge

Core uses VC_GITHUB_TOKEN for private GitHub release assets, caches metadata for
five minutes and never exposes upstream authorization or signed download URLs.
Owner feeds are JSON-compatible YAML, with separate Windows architecture feeds.
Recovery uses an explicit stable version on the download endpoint.

## Updated topics

- docs/kb/clients.md: Make Desktop release distribution.
- docs/kb/deploy.md: private release access and retention.

## Remaining acceptance

Cross-OS installation and live GitHub release publication require the release
workflow and operator testing. Local validation includes a macOS arm64 DMG build.
