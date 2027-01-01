---
title: skip-superseded-releases
date: 2027-01-02
machine: 192-168-1-5
author: sislex
---

# skip-superseded-releases

## Release train recovery

Core UI and owner trains now verify superseded publications before bumping.
The launcher takes the current version and computes the next patch itself.
Documented the recovery checks in docs/kb/deploy.md (fragment).
