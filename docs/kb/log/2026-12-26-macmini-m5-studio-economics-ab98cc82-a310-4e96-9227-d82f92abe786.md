---
title: studio-economics
date: 2026-12-26
machine: macmini-m5
author: unknown
---

# studio-economics

## Studio economics report

Added a paired RUB comparison, projections, quality filters and task replacement shares.
The report consumes submitted measurements without accessing billing or persisting data.
Recorded the contract in server-internals, protocol and shared fragments.
Reviewed the areas after 5111fa177. The only change for the other protocol
consumers is the additional REST path. The earlier Compose change in
8dc9ad55e updates the Kanban image default and leaves speech services intact.
Acceptance requests are in docs/acceptance/studio-q3-19-server.md.
