# Studio first cart tasks (23.1–23.4)

Use the [Studio demo shop](../studio-demo.md) with `--studio-dev=true`,
`--studio-demo=knowledge` and `VC_USER_MEMORY=1`. Select the demo team.
Use three separate signed-in accounts A, B and C with no prior cart preference.
Check GET `/api/memory/settings` for both switches enabled and no category
exclusions. In browser Network, copy a shop POST as fetch, retain its auth
and team headers and replace its JSON body as below. All examples POST to
`/api/studio/stages/add-to-cart`. Use the simulated shop only.

## 23.1 First request

As A send `{"firstTask":true}`. Expect 200, a generic three-step
`guidance.method` (inspect, add one, verify), provider execution, one target
question, empty stages and no preference, product, address or store identity.
With `{"firstTask":true,"page":"preview","projectId":"missing","selection":{"productId":"tea"}}`
expect 403. With no provider the first request reports manual execution.

## 23.2 Minimal clarification

Send this body with a fresh UUID (generate with `crypto.randomUUID()`).

```json
{"firstTask":true,"selection":{"productId":"tea"},"operationId":"adf8d7cb-65bb-4a46-84d9-4b13b71e823a"}
```

Expect only `missing: target` asking about store, preview or code change.
Refresh the shop and check both quantities are unchanged. Add `"page":"store"`
to that body, keeping the UUID. Expect verified, after = before + 1 in the
store only and no question. Without operationId, changing page to preview
plans sandbox stages. Replacing page with `"goal":{"target":"edit"}`
asks only for a project.

## 23.3 Explicit preference

The verified response includes `guidance.offer` for store with an epoch-ms
expiry up to 30 days away. Repeat the store body with `"remember":false`.
Expect 200 and no cart change. Repeat 23.1 in a fresh chat. No preference.
Repeat 23.2 with a fresh UUID and send the completed store body again with
`"remember":true`. Expect 200 and `guidance.preference.target` equal to
store with an expiry. A fresh 23.1 request shows that suggestion and still
asks before acting. Reusing the decision returns 409. Verify the fact in
GET `/api/memory/facts?category=studio.cart.target` as A only.

## 23.4 Comparable outcomes

As A execute another store task with a fresh UUID and explicit page.
Expect `guidance.quality.before` with count 2 and `after` with count 1.
Both success rates are 1, average clarification counts are 1 and 0,
average durations are nonnegative milliseconds including clarification
time, and average model costs are zero (no model call). Retry that UUID.
Counts stay unchanged. Plan the same request without operationId as B
and C. Both counts are zero, averages and rates null, no preference.
Check 23.1 and the facts query for each newcomer. Neither receives A's fact.
As A PATCH `/api/memory/settings` with `{"useMemory":false}`. Repeat 23.1.
The generic method remains available without preference or metrics.
Restore the original setting after the check.
