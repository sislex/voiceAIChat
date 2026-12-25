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
