---
title: operator-storage-endpoints
date: 2027-01-02
machine: macmini-m5
author: unknown
---

# operator-storage-endpoints

## Changes

Added prod_storage_switch with mandatory, target-specific owner consent. The
agent verifies the Compose diff and the running Core and Caddy environments.

## Verification

Operator MCP and REST tests cover refusal, access and one-time approval.
The REST suite also covers missing conversations and code recovery. Run
`python3 -B scripts/operator/test_prod_ops.py` for both directions,
configuration drift, local startup failure and rollback with a fake Docker CLI.

## Knowledge base

docs/kb/deploy.md, Operator storage endpoints. No data migration is performed.
