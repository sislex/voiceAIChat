# AI Studio autonomy HTTP acceptance

Use the native [Studio demo](../studio-demo.md) with the admin account and
the Demo Studio team selected. Use a disposable team session. In DevTools
Network copy the Authorization header of an authenticated Studio request.
Run the following helpers in the same site's browser console. All payments
and orders are local simulations. No payment credentials are needed.

```js
const authorization = prompt('Authorization header including Bearer')
const api = async (method, body, suffix = '', path = '/api/studio/autonomy') => {
  const r = await fetch(path + suffix, {method, headers: {authorization,
    Accept:'application/json','Content-Type':'application/json'}, body:JSON.stringify(body)})
  if (!r.ok) throw Error(r.status + ' ' + await r.text())
  return r.json()
}
const setLevel = (level, more={}, suffix='') => api('PUT',{level,...more},suffix)
const terms = {store:'demo',productId:'tea',quantity:1,amountCents:300}
let operationId
const start = (steps, extra={}) => api('POST',{operationId:operationId=crypto.randomUUID(),
  action:'start',goal:{...terms,steps,requestedAdd:true,budgetCents:300,
  expiresAt:Date.now()+600000, trigger:steps.length===1?'request':'chain',...extra}})
const step = (step,index=0,action='step',amountCents=300) =>
  api('POST',{operationId,action,index,step,terms:{...terms,amountCents}})
const stop = () => api('POST',{operationId,action:'stop'})
const shop = () => api('GET',undefined,'','/api/studio/demo/shop')
```

Read the last decision and completed array on each response. Policy decisions
return 200 with a reason. Malformed commands return 400.

## 18.1 Levels and precedence

For each n from 0 to 4, run `await setLevel(n)`, then
`await start(['add']); await step('add')`. Only levels 2–4 add one tea.
Repeat with search (all levels) and compare (1–4). With
`await start(['add'],{trigger:'chain'})` only 3–4 add. Use trigger
`schedule` or `event` for level 4 only. Each POST step supplies a trigger
invocation for the saved goal. No scheduler is required.
At level 4 get the owned Alpha ID from GET /api/projects. Set
`const projectId = prompt('Alpha ID')` then run
`await setLevel(4,{deny:['add']},'?projectId='+projectId)`.
`await start(['add'],{projectId}); await step('add')` returns forbidden.
Reset with `await setLevel(4,{},'?projectId='+projectId)`.
A personal scenarioLevel of 1 blocks add too. With level 4 and
requestedAdd false expect request_required.

## 18.2 Specific consent

Run the following at level 3. Changed terms invalidate consent. No order
or payment is completed until separately approved.

```js
await setLevel(3)
await start(['order','pay'])
await step('order',0,'confirm')
await step('order',0,'step',301) // goal_mismatch, spentCents 0
await step('order') // confirmation_required
await step('order',0,'confirm')
await step('order') // completed ['order']
await step('pay',1) // confirmation_required, spentCents 0
await step('pay',1,'confirm')
await step('pay',1) // spentCents 300
```

## 18.3 Lost response

Record `(await shop()).store.quantities.tea ?? 0`. Run
`await start(['add']); void step('add')` and disconnect after dispatch.
Reconnect and run `await step('add')` with the same ID. The count must
increase by one in total. An already completed index returns goal_mismatch
without another write. For deterministic loss between shop commit and
Core acknowledgement run `npm run test:files -- apps/server/src/routes/studioAutonomy.test.ts`.
The lost-response test expects unknown, reconciling, unknown on failed
lookup, then completion with exactly one add.

## 18.4 Revocation and stop

Run `await setLevel(3); await start(['add','add']); await step('add')`.
Run `await setLevel(0); await step('add',1)`. Expect level denial and
completed ['add']. Check the quantity has only increased once. Run
`await stop(); await setLevel(3); await step('add',1)`. Expect cancelled
and no change. A new goal with expiresAt 1 returns expired. A budgetCents
of 299 blocks the 300-cent order before confirmation.

## 18.5 Decisions

Inspect `(await api('GET')).operations.find(o=>o.operationId===operationId)`
immediately after the stop test. Expect allowed, completed, denied and
cancelled decisions with actor, index, policyVersion, confirmed and reason.
Inspect the earlier order for separate confirmation events. A POST stop
with an extra card field must return 400. GET must contain no such field,
authorization header or provider errors. Restore the personal default
with `await setLevel(2)`.
