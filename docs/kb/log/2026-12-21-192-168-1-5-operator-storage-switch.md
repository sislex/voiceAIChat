---
title: operator-storage-switch
date: 2026-12-21
machine: 192-168-1-5
author: sislex
---

# operator-storage-switch

## Changes

- Resolve service pins from the running Compose chain and verify the proposed configuration before switching.
- Back up the selected file and restore it on failed recreation. Cover source selection and rollback with a fake Docker CLI.

## Findings

- A newer release file can be absent from the container's Compose labels. A release with only a storage-node pin can still use the Storage overlay's VC_STORAGE_IMAGE.

## Documentation

- [Operator mode](../features/kb-usage.md) documents both sources and failure handling.
