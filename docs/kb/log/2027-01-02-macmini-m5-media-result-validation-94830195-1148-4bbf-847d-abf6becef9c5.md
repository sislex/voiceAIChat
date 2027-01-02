---
title: media-result-validation
date: 2027-01-02
machine: macmini-m5
author: unknown
---

# media-result-validation

## Changes

- Added safe validation details to the machine journal and tested MP4 with AVC and AAC codec parameters.

## Findings

- The video output enum rejects codec parameters. The client receives media_failed while the journal identifies mimeType and invalid_value.

## Documentation

- docs/kb/server-internals.md (Media result validation in the machine journal)
