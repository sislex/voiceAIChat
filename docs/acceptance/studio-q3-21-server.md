# Studio server acceptance for 21.1–21.5 and 11.6

Start a fresh `--studio-dev=true --studio-demo=knowledge` instance following
[Studio demo](../studio-demo.md#knowledge-memory-and-protection). Use separate
browser profiles for admin, demo-moderator and demo-outsider with the stand
password (default 123). For each request use that profile's own Bearer token
and x-sislexa-tenant-id from its Studio request. Keep IDs across profiles.
Use authenticated JSON requests from the active [Demo] Studio team. Start as
admin. The base path below is /api/studio/skills. Use a fresh instance before
the manual submission in demo step 11.4.

GET /mine and save the item whose method.input is table as T. GET
/api/lab/experiments and find the ID E of [Demo] table. GET
/api/lab/experiments/{E} and save its four runs as R. Substitute actual JSON
values for variables in the examples.

## 21.1 Repeated goals

POST /recurring with the following body built from the responses.

```js
const observations = R.map((run, i) => ({
  conversationId: run.conversationId, turnId: run.id,
  method: { ...T.method, goal: i < 2 ? 'purchase' : 'develop', input: 'cart' }
}))
const body = { observations: [...observations, observations[0]] }
```

Expect two groups with frequency 2 each and empty unresolved lists.
Each run must have a distinct nonempty conversationId. Append copies with
a null or omitted conversationId and expect the same groups. Send just the
unlinked observations and expect HTTP 200 with an empty groups array.
Replace all four methods with T.method. Expect frequency 4, component.type
function, decision reuse and skillId T.id. Change conditions to ["tax"] on
all four and expect extend. GET /mine still has one table item.
As demo-moderator repeat the same POST with admin's R and expect 404.
Use the four runs of [Demo] Independent table for a positive control on a
fresh seed. Replace R with those runs and expect two groups. As demo-outsider
repeat with the moderator's references and expect 404.

## 21.2 Component selection

POST /component with {"need":"rule"} and repeat with each label below.
Check type and a nonempty reason for each.

| need | type |
| --- | --- |
| rule | instruction |
| data | knowledge |
| computation | function |
| actions | skill |
| service | mcpServer |
| complex | scenario |
| style | mode |
| branching | condition |

## 11.6 Automatic submission

1. POST /preview with T.method. Expect T.text, audience everyone and allowed true.
   POST to the base path with the following body, initially setting consent
   to false. Expect 403. Repeat with consent true and materialRights false.
   Expect 403 and no table submission in /mine.
   ```js
   const proposal = { knowledgeId: 'demo-table', version: 1, method: T.method,
     experimentId: E, sharing: { mode: 'automatic', text: T.text, audience: 'everyone',
       materialRights: true, consent: true, aggregates: false } }
   ```
2. Replace sharing with {"mode":"suggest"}. Expect transfer.status suggested
   and no submission. Private and manual modes also keep the revision private.
   Manual submission uses /{id}/submit as in demo step 11.4.
3. POST the full proposal above with both permissions true. Save transfer.reviewId
   as Q. Expect submitted and a checking review. GET /library has no table method.
4. Sign in as demo-moderator. GET /admin shows Q without the original chat,
   file paths, source IDs or project content. POST /admin/{Q} with
   {"expectedVersion":1,"action":"publish","reason":"early"} and expect 409.
   GET /api/lab/experiments for the ID of [Demo] Independent table.
   POST /admin/{Q} with {"expectedVersion":1,"action":"verify","experimentId":"<ID>","reason":"independent"}.
   Expect confirmed after two different tasks on demo-small and demo-large.
   POST {"expectedVersion":2,"action":"publish","reason":"verified"} to the same URL.
5. GET /library as demo-moderator. The table entry contains only id, version,
   method, text and dependency. GET /{T.id}/history and GET /api/lab/experiments/{E}
   return 404. Repeat the proposal as admin and expect 409 existing_skill.
6. Before rejecting either order proposal, GET /admin as demo-moderator.
   The queue contains two checking order proposals. Admin and user each
   see their own order submission in /mine. Expect one suggestions entry
   {"task":"verify order total","owners":2,"state":"observation"}.
   GET /library contains no order method. Reject admin's pending order as
   in 11.4 and refresh /admin. One order remains and the suggestion disappears.

If a control run lacks its conversation, automatic sharing returns HTTP 409
`missing_run_conversation`. Restart the same demo instance to repair table
links and reload R before repeating the request.

## 21.3 Isolated draft

As admin GET /mine again. Select T from items by method.input === 'table'
and tools including calculator, before creating unsafe variants. Use a fresh
team if this revision already has a cube proposal. Saving the method again
advances the private revision, including during 11.6. Build this JSON from
the response and POST P to /{T.id}/cube/draft.

```js
const permission = skill => ({expectedVersion: skill.version, consent: true, materialRights: true})
const P = permission(T)
```

With a stale number expect 409 revision_conflict. Refresh T and rebuild P.
Expect the table total method, offline conditions, calculator permission,
isolated true, workData false and positive, error and boundary examples.
GET /library must omit this draft. As demo-moderator and demo-outsider repeat this POST with T.id and P and expect 404.
Setting consent to false gives 403.

## 21.4 Equal-budget comparison

POST /{T.id}/cube/compare with P. Expect six held-out tasks with the same
200-element-visit budget per implementation per task, positive savedSteps,
no newErrors, independentPassed and isolationPassed both true.
For the unsafe case POST to the base path with the following body.

```js
const body = { knowledgeId: 'demo-table', version: 1,
  method: { ...T.method, tools: ['browser'] } }
```

Save the response as U. Repeat compare with U.id and permission(U). Expect savings
and correct answers but isolationPassed and eligible false. POST
/{U.id}/cube/propose with { ...permission(U), text: U.text, audience: 'pilot' }.
Expect 409 cube_check_failed and no new entry in GET /admin.
Use algorithm ['read','deduplicate','sum'] and T.method.tools for another
new method. Use its own ID and permission(response) to compare and see newErrors [5] and independentPassed false.

## 21.5 Moderation and actual pilot usage

1. POST /{T.id}/cube/propose with { ...P, text: T.text, audience: 'pilot' }.
   First set materialRights false and expect 403. With both flags true save
   the response object as Q. GET /{Q.id}/cube/pilot returns 404 before approval.
2. As demo-moderator GET /admin. Find V in queue by V.id === Q.id. Expect
   the draft, pilot audience and comparison without owner, knowledge IDs or
   chat text. As demo-outsider try the approval below and expect 404.
3. As demo-moderator POST to /admin/{Q.id}/cube using the following JSON.
   Use the numeric version of V. The plain /admin/{Q.id} endpoint handles
   general library submissions.

   ```js
   const approval = {action: 'approve', expectedVersion: V.version, reason: 'reviewed'}
   ```

   First send expectedVersion as a string. Expect 400 with issues naming
   expectedVersion. Send approval with the number. Expect confirmed and save
   the response as A. Omitting reason on approval records pilot_approved.
4. As admin POST /{Q.id}/cube/pilot with
   `{expectedVersion: A.cube.report.version, values: [12,30]}` and expect
   result 42. Repeat with [12,"30"] and expect invalid. GET /{Q.id}/cube/pilot
   returns report.version equal to A.version, runs 2, invalidInputs 1,
   errors 0 and steps 4. As demo-outsider on the demo team expect GET 200.
   Switch to the personal tenant (omit the team header with a Bearer token)
   and expect 404. The pilot stays out of /library.
5. On a fresh instance repeat steps 1–3 with action reject and reason reviewed.
   Expect rejected, removal from the queue and 404 for the pilot. Rejection
   requires a nonempty reason. A decision consumes the checking revision.
