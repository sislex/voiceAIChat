---
title: protected-fixture-kb-repair
date: 2026-12-09
machine: mac
author: voicechat-ci
---

# Protected fixture KB repair

Reviewed the areas and intervening code changes for `deploy.md` and
`testing-operations.md` after the project gate passed 85 tests but failed the
scoped KB freshness check.

Documented the protected test directory helper, delivery/SISLEXA_HOME path
precedence, mode 0700, one-hour selective cleanup and SIGKILL regression.
Also reconciled the earlier minimal CLI credential tests with the testing topic:
project env precedence, missing-value prompts, secret output suppression and
noninteractive/explicit-configuration behavior.

Updated the existing deployment and testing topics and refreshed their checked
markers with the KB CLI. The unscoped strict check now reports only the 19
pre-existing topics already exempted by the supervisor; neither repaired topic
appears in its stale list. No production implementation or tests were changed
during this repair.
