---
title: operator-release-confirmations
date: 2026-12-18
machine: 192-168-1-5
author: sislex
---

# operator-release-confirmations

Train preparation, release deployment and production service switching now recover
pending confirmations across MCP turns. The guard checks the latest user response
and consumes each approval once across tools. Tests use mock machines and a stub
Release Center transport.

See [Operator mode](../features/kb-usage.md#режим-оператор-2).
