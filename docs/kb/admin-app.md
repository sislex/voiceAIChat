---
updated: 2026-12-25
checked: a7cbda58d
title: Frontend-модуль Administration: граница, store и подключение
areas:
  - packages/shared/src/lab.ts
  - apps/server/src/routes/lab.ts
---

# Frontend-модуль Administration: граница, store и подключение

## Laboratory budgets, replay and comparison

`routes/lab.ts` accepts a `claims` check, `budgetUsd` and `localFirst`
(default true). Validate with `POST /api/lab/experiments/validate`; starting
paid variants requires `confirmedBudgetUsd >= estimate.maxCostUsd`, otherwise
409 `budget_not_confirmed` includes the estimate. `GET /api/lab/queue`
returns the caller's lane/experiment state. The estimate uses measured recent
costs for every paid variant to report `basis: history`; otherwise it reports
`formula`, including mixed history/formula estimates.

`POST /api/lab/tasks/from-conversation` imports a published user message from
an owned conversation, redacts content, retains bounded earlier history and
sets `truncated` when content was dropped. Model stage replay, comparison and
replay lists are under `/api/conversations/:id/turns/:turnId/stages/:stageId`.
Missing, expired, redacted, truncated or non-model sources are distinguished.
See [Studio HTTP contracts](protocol.md#studio-http-contracts).

Shared's comparison helpers identify model, capabilities, both or no change.
Changing both makes the pair incomparable; a block-order change counts as a
capabilities change. The claims check accepts only `none` or `confirmed`.
Replay checks require a claim verdict even when the task omitted that check.

The Administration frontend module and its implementation knowledge are owned by Core UI.

Knowledge: `core-ui:README.md`

## Min administration dialogs

The Min administration implementation is in the owner repository
`sislex/sislexa-core-ui`, under `packages/admin-app/src`. `UsersAdmin.tsx` wraps
the complete administration screen in the UI Kit `ConfirmProvider`; removal of
a monthly limit, invitation revocation, account unblocking, cancellation of a
dirty user-creation form, and navigation away from a dirty draft request
confirmation through `useConfirm` instead of `window.confirm` or
`globalThis.confirm`.

Account blocking uses the UI Kit `Dialog` in `users/UsersPage.tsx` because it
also collects an optional reason; submitting the form with Enter applies the
block. `useAdminDraft` in `AdminWorkspace.tsx` intercepts hash links and history
navigation, restores the draft URL while confirmation is pending, and resumes
only an approved destination. Its native `beforeunload` guard remains for a
document close or reload, where the browser owns the warning.

The shared dialogs close on Escape without applying the action; nested Escape
handling dismisses only the top dialog. Confirm actions can be reached and
activated from the keyboard. These flows are covered in
`packages/admin-app/src/UsersAdmin.dom.test.tsx` in the Core UI owner checkout,
including Enter/Escape behavior, dirty navigation, limit removal and invitation
revocation.

## Studio skill moderation

The [moderation queue](protocol.md#skill-proposals-and-moderation) requires
an admin in an enabled tenant. A different user from the submitter must
verify the generated method with their own finished Lab experiment. Use at
least two new prompts and both weak and non-weak models. Publishing requires
a separate action. A common-method suggestion never grants publication rights.

## Instruction laboratory / Лаборатория инструкций / lab experiments

For a start with paid runs, Core compares `confirmedBudgetUsd` with the
estimate's `maxCostUsd`. A missing or insufficient confirmation returns
HTTP 409 with `budget_not_confirmed` and the estimate.
The queue is available at GET `/api/lab/queue`.

Core registers [Studio experiments](protocol.md#laboratory-experiments) alongside
the Lab routes. A client can use the ID of a finished single-variant Lab
experiment to freeze its tasks and checks. Studio trials have separate Lab IDs
for inspecting runs and logs. These endpoints do not establish which controls
are available in the published administration client.

The Core contract for the instruction laboratory lives in
[`packages/shared/src/lab.ts`](../../packages/shared/src/lab.ts); HTTP validation
and response assembly live in
[`apps/server/src/routes/lab.ts`](../../apps/server/src/routes/lab.ts).
For execution and persistence, see
[Instruction laboratory](server-internals.md#instruction-laboratory-2026-12-23).

For a paid experiment, Core checks `confirmedBudgetUsd` against the upper
bound returned by POST `/api/lab/experiments/validate`. The run ID also
identifies a control when confirming a [turn diagnosis](protocol.md#laboratory-experiments).

For a run under the caller's own active shared mode, Core records the mode ID,
version and dependency hashes in `LabRunResult.modeSnapshot`. Older runs and
runs without this evidence remain readable. A snapshot alone does not confirm
an adaptation. [Studio compatibility](server-internals.md#ai-studio-modes-and-compatibility)
checks both variants and every repeat.

In run results, `toolCalls[].rehearsed: true` identifies simulated actions. A simulated
shell call includes the command in `summary` and does not indicate execution on the agent.
The screen, navigation and DOM tests belong to `sislex/sislexa-core-ui`;
`core-ui:README.md` is the entry point to its owner KB. In that repository the
results implementation is
`packages/ui/src/modules/admin/components/lab/LabResults.tsx`, with DOM coverage
in the adjacent `LabPage.dom.test.tsx`.

### Variant labels in results

`LabResults` resolves a visible variant label from the trimmed explicit title,
then the selected shared mode name, then the model catalog label (falling back
to the model value), and finally the provider. The model name and provider form
a subtitle when they do not duplicate the resolved label. The variant ID is not
visible table text: it is retained in the `title` attribute of desktop column
headers and responsive `ctx-label` elements. The same resolved names are reused
by result cells, run accessibility labels and analysis findings; an ID missing
from the experiment specification is rendered as an unknown variant instead of
leaking the identifier.

### List, detail and run log

`GET /api/lab/experiments` returns the caller's experiments as list projections:
name, status, timestamps, task count and variant IDs. These rows are not complete
specifications. `GET /api/lab/experiments/:id` returns `experiment`, `runs`,
`quality`, `summary` and `analysis`. The editable/repeatable specification is
`experiment.spec`, not fields on the experiment itself. Per-run metrics, answer,
ordered tool calls, check outcomes and error are nested in `runs[].result`.
Experiment states are `running`, `finished` and `cancelled`; individual runs also
include queued, running, passed, failed, error, skipped and cancelled states.
A budget cutoff can skip a paid run. The separate acceptance endpoints allow an
administrator or the owner to read metrics and matching history. See the
[API contract](protocol.md#laboratory-experiments). Cancelling via
`POST /api/lab/experiments/:id/cancel` returns the refreshed detail response.

`GET /api/lab/experiments/:id/runs/:runId/log` returns `{ run, messages }`.
Each message carries text and `activity`; activity has kind, tool, summary and
optional detail (limited to 4000 characters per entry). The run retains its
structured `result`. Messages can be empty when no conversation remains, so the
log response is not a flat answer/tool-call object. Access to detail, cancellation
and logs is scoped to the experiment's owner.

### Creation and comparison

For a multi-turn experiment, put earlier exchanges in the task's optional `history`
and keep the current request in `prompt`. For example, two previous exchanges
use four entries in chronological order (`user`, `ai`, `user`, `ai`). The server accepts
at most 30 entries with non-empty text of at most 4000 characters and rejects other roles,
unknown entry fields and malformed JSON shapes. The saved specification in
`experiment.spec` retains these messages for clients that implement repeat. Checks evaluate
the new answer and its tool calls.

The Core repository does not own the Lab form source or its local client contract. Its pinned
`@sislexa/core-ui` dependency is a compiled artifact, and the artifact present in this checkout
does not expose a task-history editor. Therefore the labels, JSON parsing, clearing semantics
and repeat-form restoration of a newer owner checkout must be verified in that Core UI source;
they are not part of the server-side guarantee documented here.

POST to `/api/lab/experiments` accepts `LabStartRequest` and returns HTTP 201
with the detail response. For paid runs, first request an estimate at
`/api/lab/experiments/validate` and include `confirmedBudgetUsd` covering
`estimate.maxCostUsd` to avoid HTTP 409 `budget_not_confirmed`. Schema failures return HTTP 400
`invalid_experiment` with up to five path-qualified strings in `detail[]`.
Duplicate task/variant IDs and excessive run counts have separate error codes.
A non-null project must be available to the caller. Operator-mode variants require
both an administrator and a project; this is distinct from making every laboratory
API route administrator-only. Validation limits and supported checks are defined
in the linked sources rather than duplicated here.

`summarizeLabRuns` ranks variants by solved rate, then lower total cost and
shorter average duration. `labQuality` divides solved runs by the sum of solved
and failed solutions. The rate is null without evaluated answers. Infrastructure
errors have a separate count. `analyzeLabRuns` pairs repetitions by task ID
and attempt for comparisons.
`ablation` compares disabled context with a baseline of the same provider, model,
mode and execution target and reports needed/not_needed/harmful with token/time
savings. `gaps` compares failed tasks with a successful reference and reports
missing/extra tools and failed checks. `transfer` compares an extra instruction
with the baseline and reports helps/no_effect/hurts plus gained/lost tasks.
These are observed comparisons, not proof that a missing tool caused failure.

### Verification boundary

The reviewed Core checkout exports lab types from its Shared source. That does
not establish what the separately published Shared 0.1.56 archive contains.
Core UI's pinned artifact is a compiled dependency, not the owner source tree;
the laboratory screen, hash routes, polling lifecycle, form serialization and DOM
acceptance tests require verification in the Core UI owner checkout. Do not infer
those UI behaviors from the server API alone.
