---
title: migrate-reviews
date: 2026-12-25
machine: macmini-m5
author: unknown
---

# migrate-reviews

## Changes

Made review imports resumable, covered ignored index generation and narrowed
the topics tracking the shared REST and turn handlers.

## Findings

Core's architecture topic had a newer checked SHA alongside its existing
baseline. Importing both into the same exclusive path failed with EEXIST.
The kb-workflow fragment documents how migration preserves both reviews.
