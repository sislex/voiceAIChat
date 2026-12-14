---
title: model-provider-proxy
date: 2026-12-09
machine: mac
author: sislex
---

# model-provider-proxy

## Changes

Added opt-in raw Anthropic/OpenAI provider routes, service-token forwarding,
stream cancellation and usage observation with Billing admission and durable
token-attributed settlement. Added HTTP and usage parser coverage.

## Verified findings

Raw calls require their own accounting completion path: CLI receipt reconciliation
does not apply. Both paths use the same Billing reservation/start/settle API and
AccountingStore.modelUsage report. Provider concurrency is independent of run concurrency.

## Documentation

- docs/kb/llm.md
- docs/kb/agent-api-access.md

## Limitations

Core tests use a runner stub. Installed Claude Code 2.1.332 and codex-cli 0.172.0
were additionally pointed at a local capture server with isolated configuration
and dummy credentials: Claude posted /v1/messages?beta=true, Codex /responses,
both with Bearer authorization. Subscription login remains owned by the runner. A process crash during a raw request retains a
pending hold because this protocol has no durable provider receipt.
