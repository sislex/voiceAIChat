---
title: release-docker-cleanup
date: 2027-01-02
machine: macmini-m5
author: voicechat-ci
---

# Release Docker cleanup

Reviewed the cleanup commands and regression tests in 22bdba453 for SISL-1168.
The default Colima socket is passed explicitly to each prune command.
Other local Docker endpoints only allow old release tag removal.
All 16 tests in `scripts/release-train-docker.test.mjs` passed.

Recorded the test command and expected behavior in
[Testing operations](../testing-operations.md#release-docker-cleanup-tests).
