# AI Studio Q3 section 18 server acceptance

Run Core in the native demo mode documented in `docs/studio-demo.md`, sign in, and use the authenticated browser session for the requests below. The demo shop accepts `book`, `pen`, `tea`, and `coffee`; examples use `tea` at 300 cents. Generate a fresh UUID for every new operation.

The API is `/api/studio/autonomy`. `PUT` replaces the user policy. `GET` returns the policy, operations, completed steps, pending reconciliation and decision journal. Project policies use `?projectId=<owned-project-id>`; only a project owner may update them.

## Cross-user check

Start with --studio-dev=true --studio-demo=knowledge. Use separate sessions
for demo-moderator and demo-outsider (stand password, default 123), both
on [Demo] Studio. Send each session's own authorization and tenant headers.

1. As demo-moderator GET /api/studio/autonomy and copy the seeded tea search
   operationId. Use a fresh instance for a goal within its 24-hour lifetime.
2. As demo-outsider GET the same URL. The ID is absent. POST the following
   command with that ID and expect 404. The moderator's completed list stays empty.

   ```json
   {"operationId":"<ID>","action":"step","index":0,"step":"search","terms":{"store":"demo","productId":"tea","quantity":1,"amountCents":300}}
   ```

3. As demo-moderator POST the identical command. Expect one completed step.
   Confirm that the outsider's GET still omits the operation and its decisions.

## 18.1 — five autonomy levels

For each level 0–4, send `PUT /api/studio/autonomy` with `{"level":N}`. Start an operation with a goal whose exact terms are `{"store":"demo","productId":"tea","quantity":1,"amountCents":300}`, a future `expiresAt`, sufficient `budgetCents`, and `requestedAdd:true`. Use these cases:

- level 0: one `search` step with trigger `request`;
- level 1: one `compare` step with trigger `request`;
- level 2: one `add` step with trigger `request`;
- level 3: an `add` step with trigger `chain`;
- level 4: an `add` step with trigger `schedule` or `event`.

Advance a step with `POST /api/studio/autonomy` containing the operation ID, `action:"step"`, zero-based index, step and the exact terms. Expected: each listed threshold is allowed; lower levels produce a `denied` decision with reason `level`. Search and compare create no cart change. Set an owned project's policy to `{"level":4,"deny":["add"]}`, then start a level-4 add goal for that project. Expected: reason `forbidden` and no cart change. A user level never overrides the project denial.

## 18.2 — action-specific confirmation

Set level 3 and start an operation with steps `["order","pay"]`. Send `action:"confirm"` for order with its exact index, step and terms, then change `amountCents` in the step request. Expected: `denied / goal_mismatch`, the confirmation is cleared, no completed step and no payment. Confirm order again with the original terms and advance it. Expected: only order is completed. Pay still requires its own confirmation; after confirming it with unchanged terms, the result records 300 spent cents.

The goal and journal returned by GET contain the store, product, quantity, amount and outcome, allowing a client to render the consequences without storing payment credentials.

## 18.3 — duplicate protection and reconciliation

Start a one-step add operation and submit the step. During a failure drill, interrupt the response after the demo executor has accepted the write. Retry the identical step and operation ID.

Expected: Core does not call execute again while the step has a pending key. It asks the executor for that key's receipt. If the receipt cannot be checked, GET shows `pending` and an `unknown / receipt_unavailable` decision. After connectivity returns, another identical request completes the step from the receipt. `GET /api/studio/demo/shop` shows that tea quantity increased by exactly one.

## 18.4 — expiry, budget, revocation and stop

Set level 3, start a two-step chain, and complete its first add. Before advancing the second step, either set the policy to level 0 or send `{"operationId":"...","action":"stop"}`.

Expected: there is no second executor call. GET retains the first step in `completed`; the next decision is `denied / level` after revocation or `cancelled / user_stop` after emergency stop. Repeat with an expired goal or policy and expect reason `expired`. For order/payment, use a goal or policy budget below the cumulative amount and expect `budget` before the executor call.

## 18.5 — decision journal and secret filtering

Exercise three operations: an allowed add, an operation denied by a lower level, and a stopped operation. Fetch `GET /api/studio/autonomy`.

Expected: journal rows group all attempts under their operation ID and include initiator, policy version, confirmation flag, reason and distinct outcomes such as `completed`, `denied`, and `cancelled`. Submit a command with an extra field such as `card`; strict validation returns 400. Neither the response nor persisted journal contains that field or executor error text.
