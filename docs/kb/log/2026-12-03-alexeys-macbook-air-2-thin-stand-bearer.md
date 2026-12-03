---
title: thin-stand-bearer
date: 2026-12-03
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# thin-stand-bearer

## Changes

- Accept server-held Bearer credentials at the stand lease, access and Make inspector boundaries.
- Preserve lease ownership, membership, cookie isolation and read-only token restrictions.
- Cover HTTP/WS Bearer forwarding and real Identity API/session access with regressions.

## Verified findings

- The previous lease and access route used only Core cookies. The existing Identity authenticator accepts API and session Bearer credentials; a mutation-method check rejects read-only API tokens.

## Knowledge updated

- docs/kb/data-auth.md, Identity OAuth mode.

## Remaining integration

- Deploy with the separate Core UI thin-client lease forwarding change (SCU-64).
