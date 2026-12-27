---
title: dispatcher-usage
date: 2026-12-27
machine: macmini-m5
author: unknown
---

# dispatcher-usage

## Changes

Studio records dispatcher and summary cache counters and cost alongside model usage.

## Findings

Both the recorder and the database writer previously discarded auxiliary cache counters.
The attempt snapshot supplies the main model cost separately.

## Documentation

- docs/kb/llm.md (Dispatcher and summary usage in Studio)

## Open questions

None.
