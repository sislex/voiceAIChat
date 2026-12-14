---
title: chat-storage-attachments
date: 2026-12-12
machine: mac
author: alexeyrozhnov
---

# chat-storage-attachments

## Implementation

Added conversation-scoped Storage reads for Chat/Required and text-only deployments,
bounded image results, text ranges and first-page document previews. The model API
uses the existing application tool transit; explicit visual-input capability enables
the bounded JPEG fallback. Make's text file protocol is unchanged.

## Verified facts

The Storage service port exposes thumbnails but no document page selector.
The existing history MCP transport can carry a separate file-only inventory without
changing the runner's MCP URL contract. Runner health previously did not declare
visual input support.

## Updated topics

- docs/kb/server-internals.md
- docs/kb/deploy.md

## Checks

Targeted runs passed: 171 tests in turns/chatRead and 58 tests in MCP, model API,
remote client, transit and inline prompts. Server typecheck passed.
The required gate:fast was attempted repeatedly: the initial untracked dependency
artifacts widened it to gate:all; after excluding only those local artifacts,
one run received SIGTERM and subsequent foreground runs exceeded the MCP 300-second
limit during the server test suite, including a retry with four Vitest workers.
No complete required-gate success is claimed. Logs are local ignored artifacts:
artifacts/chat-attachments-gate.log, chat-attachments-gate-final.log and
chat-attachments-gate-workers4.log. The CI command tool was not available.

## Validation limits

No live minimal stand was running (minimal:status); this checkout has no .env credentials.
Real Claude/Codex image perception
was not verified. The external runner is unchanged; it must preserve MCP image blocks
and implement text-only visual inputs before advertising inputImages.
