---
title: studio-inventory-contracts
date: 2026-12-25
machine: 192-168-1-5
author: voicechat-ci
---

# studio-inventory-contracts

## Review

Verified the database search helper, authenticated Studio routes and shared
inventory and example types against bc8cdfee9.

## Findings

Catalog search uses a request-local SQLite index. Exact IDs bypass FTS.
The inventory counts distinct active IDs separately from duplicate versions.

## Updated topics

- data-auth
- protocol
- shared
