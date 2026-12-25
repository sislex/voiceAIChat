# AI Studio change-management server acceptance (Q3 §22)

Use an authenticated system-admin session on the same origin. Create an editable
shared workspace mode, save version 1, then save version 2 without changing its
creator or assistant mode. Replace placeholders below with real user IDs and use
fresh UUIDs for every job. All endpoints are under
`/api/studio/releases/<modeId>`; JSON writes require
`Content-Type: application/json`.

## 22.1 Release plan

POST the mode endpoint with:

```json
{
  "version": 2,
  "previousVersion": 1,
  "disable": "rollback",
  "audience": ["<candidate>", "<pilot>"],
  "control": ["<control>"],
  "internalCount": 1,
  "pilotCount": 2,
  "minSample": 1,
  "limits": { "errorRate": 0, "durationMs": 100, "costUsd": 0.01 }
}
```

Expect HTTP 201, stage `internal`, status `active`, and the complete immutable
plan in the response. Omitting `disable`, `minSample`, or any limit returns
400. A rollback plan whose previous revision is incompatible returns 409; using
`"disable":"close"` permits launch and closes the action on rollback.

## 22.2 Pilot and expansion

POST `jobs` as the first candidate and as the control with distinct
`{"jobId":"<uuid>"}`. Expect versions 2 and 1 respectively. Before both results
exist, POST `actions` with `{"action":"expand"}`; expect 409
`insufficient_sample` and stage `internal`. For each assignment POST
`actions` with:

```json
{
  "action": "result",
  "jobId": "<uuid>",
  "result": {
    "error": false,
    "durationMs": 10,
    "costUsd": 0,
    "isolationViolation": false
  }
}
```

Expansion now reaches `pilot`. A non-admin receives 403 for expansion.
Reassign the same candidate with a fresh job UUID and expect version 2: the
user's group remains stable within the cycle.

## 22.3 Automatic stop

On a fresh release with a high `minSample`, assign only the candidate. POST
`actions` with `{"action":"isolation","jobId":"<uuid>"}`. Expect status
`stopped`, stop signal `isolation`, a numeric stop time, and the UUID in
`affectedJobIds`. A subsequent POST to `jobs` returns 409 even though the
minimum sample was not reached. On another release, candidate error, duration,
or cost above the control plus its limit likewise stops with the corresponding
signal.

## 22.4 Rollback and re-release

POST `actions` with `{"action":"rollback"}`. Expect status `restored` and
`restoredVersion: 1`; new job assignments return version 1. Reusing an old
job UUID returns 409 before task execution, so an external operation is not
repeated. Saving a newer mode revision alone does not resume the release.
A `resume` action requires that revision plus a completed, post-stop Lab
experiment and matching variant whose compatibility and isolation checks pass.
A missing or failed control run returns 409 and keeps version 1. After a valid
run, expect status `active`, stage `internal`, an incremented cycle, the
new revision for candidate assignments, and a passed entry in `checks`.
