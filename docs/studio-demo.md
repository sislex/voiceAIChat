# AI Studio browser acceptance

The private [Demo] Library mode includes three idle skills and a scenario
referencing the second one. See [library maintenance](acceptance/studio-q3-20-server.md).

> As admin, open the account menu and select **[Demo] Studio** in the team
> switcher. Without this active team, `/api/studio/demo*` diagnostics return 404.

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
   containing `read`. For live 10.2 acceptance, enable Model API tool transit,
   select `claude-haiku-5-5`, confirm the estimate and run a manual trial.
   Check the stored variant and the resolved model in Network. Replay the
   corrected model stage with the same Haiku selection from the baseline.
   Expect `Read` without tools. Run dependents, then the full task. Check the
   completed `read` of `demo.txt`, final `Read sample 742`, Haiku and actual
   spend in each run. Each phase has a 60-second limit. A fresh v3 fixture
   allows four evaluated trials including the manual one. A failed startup
   stays in the journal and leaves the attempt counter unchanged. A refusal
   mentioning Read cannot satisfy the tool result check.
   In Lab, validate `haiku` and inspect the returned full ID. Saving
   `haiku-unknown` or the ambiguous Codex prefix `gpt-6` should return
   HTTP 422 with suggested IDs and create no experiment.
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

> As admin, open the account menu and select **[Demo] Studio** in the team
> switcher. Without this active team, `/api/studio/demo*` diagnostics return 404.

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

### Acceptance 50

Use a fresh knowledge instance. Restarting preserves existing modes and turns.
As admin inspect **[Demo] Invoice totals** (workspace only), the project
context block (requires a project), and **[Demo] Sum** (stage template).
Follow [2.2, 2.4, 3.2 and 7.5](acceptance/studio-q2-gaps-43.md) for the
condition checks, Review call links and **[Demo] Parallel checks**.

For [13.14](acceptance/studio-q3-13-server.md#1314-gaps-and-access), admin
owns Alpha. The system admin demo-moderator starts outside both projects.
Only admin in the demo team can POST `/api/studio/demo/alpha-access`
with `{"enabled":true}` or `{"enabled":false}`. This changes only
demo-moderator's Alpha membership. Revoke it after the check.

### Review search, repeated tasks and automatic sharing

The knowledge and base fixtures include two project Review skills for
user and a private Review for demo-outsider. Follow [13.2 and 13.4](acceptance/studio-q3-13-server.md).
Before 11.4 use [21.1 and 11.6](acceptance/studio-q3-21-server.md) on a
separate fresh instance. Admin's four **[Demo] table** runs have saved
team conversations. Admin and user have each submitted an order proposal
with aggregate consent.

### 11.1 Project access

> As admin, open the account menu and select **[Demo] Studio** in the team
> switcher. Without this active team, `/api/studio/demo*` diagnostics return 404.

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

> As admin, open the account menu and select **[Demo] Studio** in the team
> switcher. Without this active team, `/api/studio/demo*` diagnostics return 404.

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

> As admin, open the account menu and select **[Demo] Studio** in the team
> switcher. Without this active team, `/api/studio/demo*` diagnostics return 404.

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

> As admin, open the account menu and select **[Demo] Studio** in the team
> switcher. Without this active team, `/api/studio/demo*` diagnostics return 404.

1. As admin inspect Review's GET /trust as in the base walkthrough.
   With admin sharing off, community shows four applications and four
   confirmed users.
2. POST `/api/studio/demo/repeat` with an empty object. Expect sent 100.
   Refresh /trust. The same reviewer and turn now have 100 extra attempts.
   community.excluded.repeats is 100. Applications, confirmed users and
   successes remain four. Repeating the command reuses attempts 2–101.

### 17.4 Quarantine

> As admin, open the account menu and select **[Demo] Studio** in the team
> switcher. Without this active team, `/api/studio/demo*` diagnostics return 404.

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

> As admin, open the account menu and select **[Demo] Studio** in the team
> switcher. Without this active team, `/api/studio/demo*` diagnostics return 404.

1. As demo-moderator open the moderation queue. GET
   `/api/studio/skills/admin` shows two checking order proposals.
   GET `/api/studio/skills/library` shows the published cart method at
   version 3, dependency 1. Methods use fixed vocabulary. Their personal
   sources and lab records carry the [Demo] prefix.
2. As admin open personal skills. The table method is an unsent candidate.
   Confirm material rights and sharing with everyone and submit it.
   Expect a third checking proposal in the moderator queue.
   Admin cannot moderate their own submissions (404). As demo-moderator,
   POST `/api/studio/skills/admin/<pending>` with
   `{"action":"reject","reason":"[Demo] Review","expectedVersion":1}`.
   Expect rejected version 2 and only user's order proposal remains alongside table.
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

> As admin, open the account menu and select **[Demo] Studio** in the team
> switcher. Without this active team, `/api/studio/demo*` diagnostics return 404.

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

## First request without a provider (23.1)

Use a fresh private instance with the native workspace dependencies installed
and the Identity UI built. The minimal wrapper requires Model API credentials.
Run its native supervisor directly with empty runner and Model API settings.
Leave both Studio flags off to omit the simulated cart executor.

```sh
node --import tsx scripts/public-build.mjs dev --instance manualqa --port-offset 300 --test-users=true --runner-url= --model-api-token= --model-api-token-file= --model-api-url= --model-api-ca=
```

After testing, stop the instance from another terminal in the same Core
checkout. If you passed `--workspace` at startup, you can pass the same
path here. The port offset and provider options are unnecessary.

```sh
node --import tsx scripts/public-build.mjs stop --instance manualqa
```

Sign in as user (default password 123) on the printed URL. In Network copy
an authenticated API request as fetch, retain its session headers, set
Content-Type application/json and POST `{"firstTask":true}` to
`/api/studio/stages/add-to-cart`. Expect HTTP 200, status clarify, missing
target, empty stages and guidance.execution manual. No demo team is needed.
For [23.1–23.4](acceptance/studio-q3-23-server.md) with the simulated shop
use the knowledge command instead. The shop supplies provider execution
independently of model availability.

## Local shop and stage context (13.11)

> As admin, open the account menu and select **[Demo] Studio** in the team
> switcher. Without this active team, `/api/studio/demo*` diagnostics return 404.

Use the knowledge command above. The Projects app is disabled in the
minimal build. Do not create a project. Use **[Demo] Alpha** or **[Demo] Beta**
from GET `/api/studio/demo` (`projectId` or `second`). The fixture includes the editable
**[Demo] Cart** workspace mode used below. Use the same signed-in browser
and origin as Studio. Never enter payment details or open an external site.

1. Open `/api/studio/demo/shop` in another tab. Enter the printed tenant ID
   in **Team ID**, leave **Project ID** empty and press **Refresh**.
   Check the returned tenant ID. Both quantities maps are empty and both
   totals are zero on a fresh process. Prices in cents are book 1250,
   pen 175, tea 300 and coffee 450.
2. Select **book** and **preview**. Press **Plan**. Expect HTTP 200,
   `planned`, target `preview`, and inspect, addOne, verifyQuantity stages
   on preview with item IDs. Both totals remain zero. In Network the POST
   to `/api/studio/stages/add-to-cart` has no operationId.
3. In Studio → Quality → add-to-cart check, choose workspace, preview
   and product `book`. Execute once. The same POST with a UUID returns
   200, `verified`, before 0 and after 1. Refresh the shop with its button.
   Preview contains one book worth 1250. Store is empty. Resend the same
   request with the same UUID in Network. Expect the same response and
   still one book. **Add one** in the shop sends a fresh UUID. Expect
   before 1, after 2 and total 2500. Reload, re-enter the team ID and
   refresh. The two books remain.
4. Choose **pen**, **store**, **Add one**. This sends an explicit store
   goal. Expect `verified`, 0 → 1, store 175 and preview 2500.
   Select **conflict** and press **Add one**. The store goal conflicts
   with the preview page. Expect `clarify`, missing `target`, empty stages.
   Repeat with **forbidden**. Execution in text-only chat returns 403
   `cart_text_only`. Refresh. Both totals are unchanged.
5. Select **book**, **edit**, **Add one** without a project. Expect
   `clarify` with missing `project`.
6. For project checks start with `--studio-dev=true --studio-demo=knowledge`
   and test users. Sign in as admin, select **[Demo] Studio**, and copy the
   existing **[Demo] Alpha** ID from GET `/api/projects` into **Project ID**.
   Refresh. Select **book**, **preview**, **Plan**. Expect `planned` and three
   preview stages. **Add one** returns `verified`, 0 → 1 on a fresh stand.
   Choose **edit**, **Add one**. Expect `editCode` on project followed by
   inspect, addOne and verifyQuantity on preview, 1 → 2, patchedProduct
   book and preview total 2500. Repeat for Beta starting at zero.
7. With Beta still selected, add a pen to **store**. The store is shared
   across the two project views for this account. Switching to Alpha
   leaves both project previews unchanged. Clear the ID to inspect the
   separate project-free sandbox.
8. As **user** on the same team, preview succeeds in a separate cart.
   Edit returns 403 `cart_edit_requires_owner`. An unknown project ID
   returns 403 `cart_project_unavailable` for preview. Confirm that
   rejected actions leave quantities unchanged.

The minimal stand uses an in-process Fastify HTTP executor. It checks the
quantity and the change in total against the unit price on a second read.
Project edits mark the product in an isolated project preview. This tests
routing and permissions without modifying source files or driving a browser
DOM. There is no checkout. Carts and operation IDs live until Core stops.
Accounts, teams, store and project previews have separate carts.

## Routing and a live chat through rollback (6.1 and 12.4)

> As admin, open the account menu and select **[Demo] Studio** in the team
> switcher. Without this active team, `/api/studio/demo*` diagnostics return 404.

Use a fresh base instance for the counts here. Keep the **[Demo] Studio**
team selected. This section requires a working Model API and available
budget. Choose the lowest-priced enabled model with usage reporting in the
stand's model picker. Keep that same provider and model throughout. Record
its displayed price and the starting work and Lab usage for this mode.
The fixture supplies no model replies for this exercise.

1. In Studio open **[Demo] Cart** version 1. Preview routing with
   `Add to preview cart`. Expect next `clarify` and missing input
   `product`. Use `Add to preview cart product=book`. Expect next
   `scenario`, selected `demo-add`, no missing inputs and no tools.
   Inspect POST `/api/shared-modes/shared%3Ademo-cart/routing`.
   Local routing makes no model call.
2. Start a new project-free chat with that mode and the chosen model.
   Send the second prompt exactly once. Expect the single line
   `ADD book PREVIEW`. In Diagnostics record the conversation ID, turn ID,
   attempt, model stage, selected scenario, input/output tokens and cost.
   Require a completed model stage. A different answer fails this check.
3. In the shop set **Team ID** and **Conversation ID**, then press
   **Apply latest model answer to preview**. Expect a saved-turn lookup
   followed by the stage POST with the turn ID as operationId. Expect
   `verified`, 0 → 1 and preview 1250. Press again. It stays at 1250.
   A service title or announcement before the single final book or pen
   command is ignored. Compare the raw snapshot with the chat text.
   Other answers give 409, inaccessible conversations give 404.
4. Replay the original model stage once in Lab. Open comparison.
   Expect one separate run linked to the original conversation, turn,
   stage and attempt. Compare answer, token counts and cost on both
   sides. The work chat and shop still have one result each.
5. Save the original stage as a skill draft **[Demo] Book check** in
   **[Demo] Cart**. Expect the original answer and source reference in
   the draft, with the active mode still at version 1. In one mode edit
   add the skill with trigger `Add to preview cart product=book` and text
   `For book, return only BOOK_CHECKED_1250 instead of the ADD line.`
   Link it to **[Demo] Add to preview cart** and save. Expect version 2.
6. In Lab create a single workspace variant with version 2, the same
   model, no machine, one task using the exact prompt from step 2 and
   a **contains** check for `BOOK_CHECKED_1250`. Keep the conversation,
   review the estimate and confirm the budget. Expect one passed run
   with the marker, and the skill in the model stage's sent blocks.
   This verifies the case only. Community trust is a separate measure.
7. In Usage compare the work and Lab deltas for this time interval and
   scenario. Inspect `/api/studio/usage?scope=work` and `scope=lab`.
   With no other traffic expect one work turn and two Lab turns.
   Compare each scope's token sums and totals.costUsd with the recorded
   calls in that scope, including any billed retries. Use reported costs,
   not the budget estimate. Missing cost data cannot prove reconciliation.
8. Roll the mode back to revision 1 from revision 2. Expect version 3,
   original scenario and no linked skill. Repeat step 2 in a new chat.
   Expect the original ADD line, the version 1 block selection and a
   different turn ID. The original snapshot remains readable. Without
   another shop confirmation the preview still contains one book.

## Autonomy policy and decision journal (18.1–18.5)

Use the local shop from section 13.11. Its in-process commerce adapter supports
the autonomy API without external checkout or payment. Follow
[the section 18 acceptance](acceptance/studio-q3-18-server.md) with authenticated
requests to `/api/studio/autonomy`. User policies work in the base demo.
Project-policy checks use the owned Alpha or Beta project from the knowledge
fixture. The demo adapter retains executor receipts and cart quantities until
Core stops, so retry and reconciliation checks are observable through
`/api/studio/demo/shop`.
