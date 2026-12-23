---
title: release-checkout-retry
date: 2026-12-23
machine: 192-168-1-5
author: sislex
---

# release-checkout-retry

Kanban now resets leftover local release branches and retries transient push
failures. An empty remote lease protects branches created during checkout.
Real Git tests cover exhausted retries, recovery, a lost response and a
concurrent branch. See docs/kb/features/releases.md.
