# AI Studio Q3 server acceptance, 6.2 and 6.3

Open the browser console on the Core origin with a valid Studio account.
Use a test session token at the prompt. No model or demo seed is needed.

```js
const token = prompt('Bearer token')
const run = async (change = () => {}) => {
  const request = structuredClone(plan)
  change(request.nodes, request)
  const response = await fetch('/api/studio/graphs/run', {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(request)
  })
  return [response.status, await response.json()]
}
const schema = fields => ({
  type: 'object', additionalProperties: false, required: Object.keys(fields),
  properties: Object.fromEntries(Object.entries(fields).map(([k, type]) => [k, { type }]))
})
const node = (id, tool, dependsOn, inputs, fields, out = fields) => ({
  id, goal: id, done: 'All fields present', dependsOn, executor: { kind: 'program', tool },
  inputs, inputSchema: schema(fields), outputSchema: schema(out), writes: Object.keys(out),
  budget: { maxBytes: 4096, timeoutMs: 5000 }
})
const shop = { catalog: 'string', cart: 'number' }
const plan = { parallelism: 2, nodes: [
  node('products', 'copy', [], { catalog: { value: 'Tea' } }, { catalog: 'string' }),
  node('basket', 'copy', [], { cart: { value: 2 } }, { cart: 'number' }),
  node('build', 'merge', ['products', 'basket'], { a: { from: 'products' }, b: { from: 'basket' } },
    { a: 'object', b: 'object' }, shop),
  node('verify', 'check', ['build'], {
    cart: { from: 'build', field: 'cart' }, catalog: { from: 'build', field: 'catalog' }
  }, shop, { ok: 'boolean' })
] }
```

## 6.2 Contracts and scheduling

Run each expression separately. Each starts from a fresh copy.

```js
await run(n => n[0].outputSchema = schema({ catalog: 'number' }))
await run(n => n[0].executor.tool = 'unknown')
await run(n => n[0].dependsOn = ['verify'])
await run(n => n[0].writes = [])
await run(n => n[0].budget.maxBytes = 1)
await run()
```

1. HTTP 200 reports a failed products step with invalid_output. Basket completes.
   Build and verify are blocked and have no start sequence.
2. HTTP 422 invalid_graph rejects the unknown tool before execution.
3. HTTP 422 invalid_dependency rejects the cycle before execution.
4. HTTP 422 write_denied rejects the missing permission.
5. HTTP 200 reports budget_exceeded and blocks the join.
6. HTTP 200 returns the corrected plan and four completed steps. Inspect
   plan.nodes[].inputs to trace each value to its source.

## 6.3 Parallel shop and conflict handling

```js
await run()
await run((_, request) => request.parallelism = 1)
await run(n => n[1] = node('basket', 'copy', [], { catalog: { value: 'Coffee' } }, { catalog: 'string' }))
```

1. Expect peakParallelism 2. Both branches start before either finishes.
   Build starts after both finishes and outputs `{"catalog":"Tea","cart":2}`.
   Verify starts after build finishes and outputs `{"ok":true}`.
2. Expect peakParallelism 1 and identical outputs.
3. Products keeps Tea and basket keeps Coffee. Build reports merge_conflict
   with key catalog and both writer IDs. It publishes no output. Verify stays blocked.

For a mixed run on a deployment with Claude access, try both spellings.
The first two requests call a real model.

```js
const mixed = model => run(n => {
  n[0].executor = { kind: 'model', provider: 'claude', model }
  n[0].goal = 'Copy input unchanged'
})
await mixed('claude-haiku-5-5')
await mixed('haiku')
await mixed('haiku-invalid')
```

Both valid names should return 200 and dispatch `claude-haiku-5-5`.
A conforming JSON reply follows the same merge path. Runner failure reports
`model_failed`. The third request should return 422 `unknown_model` with
nodeId `products`, the submitted name and catalog choices before any branch starts.
With Haiku disabled, both valid names should return 403 `model_unavailable`.
