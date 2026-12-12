---
title: chat-generated-attachments
date: 2026-12-12
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# chat-generated-attachments

## Changes

Chat can create Storage files and PNG images on an empty conversation. Assistant messages retain Storage references and previews across reloads.

## Findings

ChatLayout previously ignored origin. Core now passes labels to both Storage backends. Chat rendering uses a separate text-only model request with the turn client and bounded SVG rasterization.

## References

- docs/kb/llm.md
- docs/kb/server-internals.md
