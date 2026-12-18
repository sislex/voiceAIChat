---
title: operator-storage-confirmation
date: 2026-12-18
machine: 192-168-1-5
author: sislex
---

# operator-storage-confirmation

## Storage confirmation recovery

The operator previously recovered only package releases. Storage retries now retain the
original deadline and require explicit approval before a single launcher invocation.
Verified with a mock launcher and an injected clock in operatorMcp.test.ts.

Updated [Operator mode](../features/kb-usage.md#режим-оператор-2).
