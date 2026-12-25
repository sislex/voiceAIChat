# Studio change management, server acceptance

Use the [local knowledge demo and shop](../studio-demo.md#local-shop-and-stage-context-1311).
Select the demo team. Replay requests in browser Network with JSON bodies,
keeping the signed-in user's Authorization and team headers. Use admin as
the mode owner and user as control. Substitute actual account IDs if different.
Use fresh UUIDs (browser console `crypto.randomUUID()`) for each job or
cart operation except for deliberate retries.

## Setup

As admin POST `/api/shared-modes` with

```json
{"name":"Release QA","assistantMode":"workspace","instructions":"Answer concisely","grants":[{"kind":"user","userId":"user"}]}
```

Save the returned mode.id as M. PUT `/api/shared-modes/M` with the same
body plus `"version":1` and change instructions to "Answer in one line".
Expect version 2. Use R = `/api/studio/releases/M`. GET R reads state.
All actions below are POST R/actions as admin unless specified.
Create a fresh mode for independent cases.

## 22.1 Freeze the plan

POST R with this body, first omitting limits, then omitting disable.
Expect 400 each time and GET R still returns 404.

```json
{"version":2,"previousVersion":1,"disable":"rollback","audience":["admin","pilot","last"],"control":["user"],"internalCount":1,"pilotCount":2,"minSample":1,"limits":{"errorRate":0,"durationMs":100,"costUsd":0.01}}
```

The complete body returns 201, active, internal. Another POST R returns
409. For an incompatible case change assistantMode to chat on the PUT
during setup. Rollback as the disable strategy then returns 409 on launch.
With disable set to close expect 201, incompatible includes previousVersion.
Send `{"action":"rollback"}`. Expect closed and POST R/jobs returns 409.

## 22.2 Expand

1. POST R/jobs with `{"jobId":"UUID"}` as admin. Expect candidate, version 2.
   Repeat with a new UUID, expect the same group and version. As user expect
   control, version 1. Keep the IDs. The server uses the authenticated account.
2. Report one admin job with the following body. Send `{"action":"expand"}`.
   Expect 409 and GET R still shows internal because control has no result.

```json
{"action":"result","jobId":"UUID","result":{"error":false,"durationMs":20,"costUsd":0.02,"isolationViolation":false}}
```

3. Report the control job with the same metrics. Expand as user (403),
   then admin (200, pilot). Repeat with fresh jobs and results from both
   groups to reach general. The audience prefix opens 1, 2, then 3 slots.
   Pilot and last are example IDs. To visit as those users, grant them mode
   access in both setup requests and use their IDs in the plan. Existing
   assignments stay fixed within a cycle. Grants are always checked.

## 22.3 Stop

1. On a fresh release set minSample to 100. Assign the first admin job J.
   Immediately send `{"action":"isolation","jobId":"J"}`. Expect stopped,
   stops[0].signal = isolation, a millisecond timestamp and J in affectedJobIds.
   A new POST R/jobs returns 409 even after refresh.
2. On separate fresh releases use the 22.2 results. Keep control unchanged.
   For candidate set error true, durationMs 121 or costUsd 0.04, one change
   per release. The second result stops the release with signal errorRate,
   durationMs or costUsd respectively. Limits are absolute increases over
   the control mean per job.

## 22.4 Restore and verify

1. On a fresh release POST `/api/studio/stages/add-to-cart` with
   `{"mode":"M","page":"store","selection":{"productId":"tea"},"operationId":"UUID"}`.
   Expect verified, releaseVersion 2 and a quantity increase of one.
2. Send `{"action":"rollback"}`. Expect restoredVersion 1. Retry the
   identical cart request (409). Refresh the shop. Quantity is unchanged,
   with no checkout. A fresh operation UUID returns releaseVersion 1 and
   adds exactly one. A new R/jobs assignment also uses version 1.
3. Repeat the setup PUT with version 2 and corrected instructions.
   Send `{"action":"resume","version":3,"experimentId":"missing","variantId":"fix"}`.
   Expect 409, checks ending in passed false and new jobs still on version 1.
4. With an available Lab runner, substitute its full model ID and M below.
   POST `/api/lab/experiments/validate` and then `/api/lab/experiments`
   with the same spec. Use a local model or an approved budget (paid runs
   require confirmedBudgetUsd covering estimate.maxCostUsd).

```json
{"name":"Fix QA","projectId":null,"tasks":[{"id":"check","title":"Check","prompt":"Reply OK","checks":[{"kind":"contains","values":["OK"]}]}],"variants":[{"id":"fix","provider":"claude","model":"MODEL","assistantMode":"workspace","sharedModeId":"M"}]}
```

5. Wait for GET `/api/lab/experiments/ID` to show finished, passed checks
   and a clean sandbox. Repeat resume with experiment.id. Expect 200,
   passed true with run IDs, cycle 2, internal and version 3 for admin.
   A missing runner can be covered deterministically with
   `npm run test:files -- apps/server/src/routes/studioReleases.test.ts apps/server/src/routes/studioCart.test.ts`
   which uses Fastify, SQLite, the Lab runner and simulated model and shop.
