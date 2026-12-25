# AI Studio acceptance 43 — replay quality and parent metrics

## Reproduce with server tests

```sh
npm run test:files -- apps/server/src/studio/demo.test.ts apps/server/src/routes/studioAcceptance.test.ts apps/server/src/lab/stageReplay.test.ts apps/server/src/routes/rest.turnStages.test.ts apps/server/src/db/database.turnStages.test.ts
```

The demo test starts a loopback Fastify listener with the base fixture and a
provider client that reports an error. Before the fix one POST yielded two
errors ranked 1 and 2, both marked as regressions, and no parent metrics.
Expect two unavailable rows, an empty ranking and three calls including
the original. The successful replay test checks $0.125 per call, $0.25
combined and one turn in each usage scope.

## Check the native stand

1. Follow [the base setup](../studio-demo.md) with a fresh instance. Sign in
   as admin, select **[Demo] Studio**, then inspect **[Demo] Review**.
   Reuse authentication and active team headers from Network.
2. On GET `/api/conversations/<id>/turns/<turnId>/stages`, locate the completed
   model stage and record its attempt. Append `/model` to get the stage URL.
   Check that the original passes in GET `<stage>/comparison?attempt=<attempt>`.
   On a fresh review the model takes 20 ms. The nested tool adds no model call.
3. With the provider offline, POST `{"model":"haiku"}` to
   `<stage>/replay?attempt=<attempt>`. Use a valid configured model so
   admission succeeds (201). Wait for the experiment and any retry to finish.
   Refresh comparison. Each provider error has outcome unavailable, null
   rank and regression false. No such ID occurs in ranking.
4. Repeat with a working provider on a priced work turn following
   [the live chat walkthrough](../studio-demo.md). A failed check on a
   nonempty answer against a passing original signals regression. A passing
   answer ranks ahead of it. Pending, skipped and cancelled rows never rank.
5. Compare metrics on both GETs. For one original model attempt expect
   firstAttempt to contain that call, repeats to sum completed Lab calls
   including errors and retries, and total to add both groups. Check calls,
   durationMs and costUsd separately. Missing measurements stay null, including
   the demo's missing original price. A measured cancellation counts as work.
   For multiple model attempts the turn includes later attempts in repeats,
   while comparison covers only the selected source attempt and its replays.
   Refresh again to verify stable totals and unchanged work history.
