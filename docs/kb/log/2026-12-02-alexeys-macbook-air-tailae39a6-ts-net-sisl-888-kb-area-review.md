---
title: sisl-888-kb-area-review
date: 2026-12-02
machine: alexeys-macbook-air-tailae39a6-ts-net
author: voicechat-ci
---

# sisl-888-kb-area-review

## Reviewed area changes

Reviewed the topic front matter and relevant descriptions for all 24 stale topics
reported by the strict KB gate. Compared each topic's complete areas against its
checked revision, rather than assuming every server.ts change affects its feature.

- From a8b37746, the only server.ts change passes browserWindowRunnerVersion to
  MachineWindowRunners. Token authentication, Kanban/QA/preparation/merge bridges,
  KB usage, LLM assembly, retouch admission and UI delivery are unchanged.
- machineWindowRunner.ts and its regression test add descriptor version/path and
  installation-marker checks before health. Reader's remote.integration.test.ts
  replaces the missing-file fixture with a dev descriptor followed by an installed
  descriptor and marker. This is the protocol topic's only changed area.
- The Compose delta from a8b37746 changes Make, Playwright Reader, browser-runner
  and Kanban image pins (release-train commits 0c7f16577, fe391470f, b2861fc7a).
  Voice images, URLs, credentials and wiring do not change.
- The conventions delta from bcf33d616 only pins Agent 0.26.0 and Core UI 1.5.68
  in package.json. Gate scripts, npm scripts and final TypeScript configuration
  have no net change in those areas.

## Documentation changes

Corrected the obsolete port/token-only discovery description in
features/make-browser.md. Updated clients, data-auth, deploy,
features/playwright-reader, protocol, server-internals and testing-operations
with the validated discovery contract, rollout requirement and regression scope.
Other reviewed topics retain their prose because their behavior is unchanged.
Refreshed checked/updated through the configured CLI after this review.

## Validation scope

This repair changes Markdown only. Strict KB validation and index generation
verify the affected documentation; the supervisor owns the full project rerun.
No implementation, tests, gate selection or exceptions were changed.
