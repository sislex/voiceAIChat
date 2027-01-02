---
title: chat-camera-routing
date: 2027-01-02
machine: macmini-m5
author: unknown
---

# chat-camera-routing

## Changes

Route camera recording requests to a Chat worker and scope the recording tool to the request.

## Findings

The dispatcher could answer directly and the Computer matcher could miss video requests.
The generic device selector preferred the sole online eligible machine.

## Documentation

- docs/kb/llm.md (fragment for SISL-1183)
