# AI Studio browser acceptance

Run from the Core checkout with the native minimal dependencies available.
Use a fresh private instance and an unused port offset. Keep the current branch.

```sh
npm run minimal:dev -- --keep-branches --instance studioqa --port-offset 100 --studio-dev=true --studio-demo=base
```

The optional fixture runs before services start, only in the native loopback
dev supervisor with test users. Docker and production do not run it. The
reviewer accounts have random passwords. These are simulated work histories
inside a disposable stand. They do not execute models, tools or real checks.

1. Open the URL printed by the supervisor. Log in as admin (default password
   123 unless overridden) and select the **[Demo] Studio** team. Keep this
   tenant active for all checks. The supervisor prints its ID, baseline ID
   and the conversation and turn IDs under [studio-demo].
2. In AI Studio find **[Demo] Review** under **[Demo] Review mode**.
   In work evidence the four reviewers have four successes in the same
   context. Community trust is `project`. The admin already has one
   independent personal success. Enable sharing for version 1. Community
   trust becomes `verified` with five contributors. Disabling sharing
   returns to four. Inspect the item's GET/PUT `/trust` response in Network
   for `community.confirmedUsers` and `community.level`.
3. Open **[Demo] Dependent stages** in experiments. The baseline has a
   model stage and a dependent read tool. GET
   `/api/studio/experiments/<baselineId>` returns `diagnoses[0].dependents`
   containing `read`. No paid replay is needed.
4. Open **[Demo] Access denied** and inspect turn execution in Diagnostics.
   In Network inspect GET
   `/api/conversations/<conversationId>/turns/<turnId>/diagnosis`.
   The entry for stage `read` has code `permission_denied` and a nonempty
   `recommendation` string. Rendering that field is a separate UI change.
5. Check freshness of **[Demo] Review mode** version 1. GET
   `/api/studio/freshness?itemId=shared%3Ademo-review` initially reports
   `fresh`. Stop with Ctrl+C and restart the same instance.

```sh
npm run minimal:dev -- --keep-branches --instance studioqa --port-offset 100 --studio-dev=true --studio-demo=change
```

The source mode **[Demo] Source** advances from 1 to 2. Expect
`needs_recheck`, one changed item and `pending.trigger` equal to `change`.
Trust falls to `experimental` with `dependency_changed`. Refresh and repeat
the change command after stopping. The pending check, baseline and demo
conversations remain unique. The fixture never resets a changed dependency
or the admin's sharing choice. Use a new instance for a clean run.

## Knowledge, memory and protection

Use a separate fresh instance. The native fixture extends base. The knowledge
alias starts the same data. Run the sections in order, before changing the
source version. Each restart below requires stopping the previous process.

```sh
npm run minimal:dev -- --keep-branches --instance knowledgeqa --port-offset 200 --studio-dev=true --studio-demo=knowledge
```

Open the printed URL. The accounts admin, user, demo-outsider and
demo-moderator use the stand password (default 123, or pass the same
`--test-users-password` on each start). The last account is a system admin.
Use separate browser profiles and select **[Demo] Studio** in each.
Keep the stand private. The four original trust reviewers still have random
passwords. The skill controls are simulated and use no real model.

In DevTools Network, copy a successful Studio request as fetch and reuse
its authentication and tenant headers for the calls below on the same origin.
For JSON writes use Content-Type application/json. Unless stated otherwise,
expect HTTP 200. GET `/api/studio/demo` as admin returns the IDs below.
The startup log also prints the published and pending review IDs. Other
accounts get 404 on the demo diagnostics and actions.

### 11.1 Project access

1. Open project selection and inspect GET `/api/projects`. Admin and user
   see **[Demo] Alpha** (projectId) and **[Demo] Beta** (second).
   demo-outsider sees an empty list. Project writes remain disabled.
2. In Studio knowledge select Alpha, or POST `/api/studio/knowledge/search`
   with `{"projectId":"<projectId>"}`. Admin and user see **[Demo] Alpha**
   with **[Demo] Check totals**. Repeat with Beta and that entry disappears.
   A direct Alpha search as demo-outsider returns 404.
3. Admin owns both projects. To test member restrictions, POST
   `/api/studio/knowledge` as user with
   `{"projectId":"<projectId>","scope":"project","key":"demo","goal":"Invoice","text":"[Demo] Test","source":"manual","evidence":[],"enabled":true,"conditions":[],"expectedVersion":0}`.
   Expect 404. Admin can publish this entry and user can find it in Alpha.

### 14.1 Scope and 14.4 consent

1. As admin open memory. GET `/api/studio/demo` shows a non-null doneAt
   for **[Demo] Invoice**. The alpha and beta arrays are live memory
   selections using the completed task ID. Both contain preference
   (**[Demo] Prefer short tables**). Neither contains taskFact
   (**[Demo] Invoice number 42**).
2. Grant consent for revision 1 of the preference to Alpha. POST
   `/api/memory/consents` with
   `{"factId":"<preference>","revision":1,"recipientProjectId":"<projectId>","fields":["text"],"expiresAt":<future Unix milliseconds>}`.
   Use Date.now() + 3600000 for the timestamp. Expect 201 and pending.
3. Publish via POST `/api/memory/consents/<id>/publish` with an empty
   object. Expect published and a new publishedFactId. Refresh the demo
   diagnostics. Only alpha contains this new ID. The original preference
   stays in both. The member gets project context, not a personal copy.
4. DELETE `/api/memory/consents/<id>`. Expect review_required and the
   published ID to disappear from alpha on the next read.

### 15.4 Restore an archived fact

1. GET `/api/studio/memory` as admin. Find **[Demo] Display totals in EUR**
   (archived). POST `/api/studio/memory/<archived>` with
   `{"action":"restore","expectedRevision":1}`. Expect 409, reason failed,
   a failed report and the fact still archived.
2. Edit **[Demo] Unit: unknown** using PUT `/api/memory/facts/<parent>`
   with `{"expectedRevision":1,"text":"[Demo] Unit: EUR"}`.
   Expect revision 2.
3. Repeat step 1's POST. Expect active and report.result passed at zero
   cost. The archive no longer lists this fact. The fixture checks the
   linked parent's actual value and revision.

### 17.3 Duplicate confirmations

1. As admin inspect Review's GET /trust as in the base walkthrough.
   With admin sharing off, community shows four applications and four
   confirmed users.
2. POST `/api/studio/demo/repeat` with an empty object. Expect sent 100.
   Refresh /trust. The same reviewer and turn now have 100 extra attempts.
   community.excluded.repeats is 100. Applications, confirmed users and
   successes remain four. Repeating the command reuses attempts 2–101.

### 17.4 Quarantine

1. As admin GET `/api/studio/freshness?itemId=shared%3Ademo-middle` and
   repeat for shared:demo-output. Both have pending.trigger schedule.
   The chain is input → middle → output. The queue runs on demand.
2. Quarantine **[Demo] Sum** in **[Demo] middle**. POST
   `/api/studio/items/<encoded skill>/safety` with
   `{"action":"quarantine","version":"1"}`. Use encodeURIComponent on
   the skill ID from demo diagnostics. Expect blocked true and the
   invoice scenario in scenarios. GET the same URL with the encoded
   scenario ID instead. Expect blocked true.
3. POST `/api/studio/demo/run` with an empty object. The freshness worker
   returns executed [] and states fresh, failed, failed in chain order.
   Middle and output remain queued and recommended is false for both.
   For a positive control on a separate fresh instance, run before
   quarantine. Both queued modes execute and lose their pending flags.

### 11.4 Moderation and 11.5 dependency history

1. As demo-moderator open the moderation queue. GET
   `/api/studio/skills/admin` shows one checking order proposal.
   GET `/api/studio/skills/library` shows the published cart method at
   version 3, dependency 1. Methods use fixed vocabulary. Their personal
   sources and lab records carry the [Demo] prefix.
2. As admin open personal skills. The table method is an unsent candidate.
   Confirm material rights and sharing with everyone and submit it.
   Expect a second checking proposal in the moderator queue.
   Admin cannot moderate their own submissions (404). As demo-moderator,
   POST `/api/studio/skills/admin/<pending>` with
   `{"action":"reject","reason":"[Demo] Review","expectedVersion":1}`.
   Expect rejected version 2 and the order proposal leaves the queue.
3. Stop and restart with the same instance.

```sh
npm run minimal:dev -- --keep-branches --instance knowledgeqa --port-offset 200 --studio-dev=true --studio-demo=change
```

4. As demo-moderator inspect GET `/api/studio/skills/admin/<published>/history`.
   Version 4 is stale with dependency 2 and cart has left the library.
   POST `/api/studio/skills/admin/<published>` with
   `{"action":"rollback","expectedVersion":4,"version":3,"reason":"[Demo] Rollback"}`.
   Expect published version 5, dependency 1. A repeated change keeps version 5.

### 15.3 Replay the deletion journal

1. Before restore, GET `/api/studio/demo` as admin. backup contains the
   forgotten ID, restored false and matches 0. The fixture copied its
   isolated SQLite database with **[Demo] Forgotten code 412** still
   active and then forgot it. Stop the stand.
2. Run the following command. It overwrites only the disposable demo
   database from its pre-deletion backup, preserving the deletion journal.

```sh
npm run minimal:dev -- --keep-branches --instance knowledgeqa --port-offset 200 --studio-dev=true --studio-demo=restore
```

3. Reopen the team. GET `/api/studio/demo` shows the same backup.id,
   restored true and matches 0 after startup reapplyDeletions. Startup
   fails if lookup by ID or search still finds the fact. Repeating this
   restart leaves the other exercises intact.
