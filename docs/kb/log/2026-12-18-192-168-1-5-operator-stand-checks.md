---
title: operator-stand-checks
date: 2026-12-18
machine: 192-168-1-5
author: sislex
---

# operator-stand-checks

## Operator merge checks

Updated `OPERATOR_INSTRUCTIONS` and its regression test. The operator uses
`make_stands` to locate the checkout containing the changes, runs typecheck
and changed tests via repository scripts, and reports missing dependencies
and skipped checks alongside successes and failures.

Documented in [Operator mode](../features/kb-usage.md).
