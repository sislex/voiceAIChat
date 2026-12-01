---
title: browser-window-preparation
date: 2026-12-01
machine: alexeys-macbook-air-tailae39a6-ts-net
author: alexeyrozhnov
---

# browser-window-preparation

## Changes

Completed the interrupted Core browser-window preparation implementation, added
machine-selection and agent-transport tests, and covered 202/status/automatic start
through embedded and remote Reader HTTP boundaries. Caddy forwards preparation
status and stop requests to Core.

## Verified findings

Agent SA-14 uses browserWindow.ensure with version/url and correlated
browserWindow.status frames. Core requires a centrally configured runner release.
The published MakeStandWindow RPC contract is synchronous; its opening waits for
preparation while REST start returns 202 and schedules the window after ready.

## Validation

The six focused suites passed (57 tests): windowPreparation, browserWindowProtocol,
remote.integration, infra.caddy, protocol and machineWindowRunner. Server and Shared
typechecks passed. The required gate:fast did not finish within the remote command
limit: the final scoped attempt exited 124 at 290 seconds. Its complete captured
output is artifacts/browser-window-gate-fast.log; it contains no failed test report.
This is not a successful gate result. Caddy/Compose routing has its own tested commit.

## Documentation

- docs/kb/features/make-browser.md#headed-windows-on-the-users-machine
