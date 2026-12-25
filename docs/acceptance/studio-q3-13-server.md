# Studio Q3 section 13 server acceptance

Start the knowledge stand in [studio-demo](../studio-demo.md). Sign in as
user (developer), select **[Demo] Studio** and reuse the authentication and
team headers from a successful Studio request. For the curl examples set
BASE to the Core origin and TOKEN to the active team session token.

```sh
curl -fsS -H "Authorization: Bearer $TOKEN" "$BASE/api/studio/items/inventory"
curl -fsSG -H "Authorization: Bearer $TOKEN" "$BASE/api/studio/items" --data-urlencode 'q=положить в корзину'
```

For reproducible project grants and counts run
`npm run test:files -- apps/server/src/routes/studioItems.test.ts`.
The four numbered cases exercise Fastify with a fresh database.

## 13.1 Inventory

Compare GET `/api/studio/items/inventory` with GET `/api/studio/items?pageSize=200`.
Expect identical totals. Each of byType, bySource and byScope sums to total.
Tools and MCP servers count as executors. The remaining items count as
configurations. Subtract duplicates (same ID and version) and otherVersions
(additional distinct revisions) from sourceRows to obtain active heads.

The clean developer test returned 69 heads (delta −14 against 83), 0 duplicates
and 0 other versions. It contained 6 instructions, 0 skills, 2 scenarios,
39 tools, 7 MCP servers, 11 context blocks, 0 built-in texts and 4 modes.
Scopes were system 15, personal 6, account 46 and builtin 2.
This fixture has no project or shared entries and excludes admin texts.
Compare with an admin request and with project membership to see scope changes.
The demo also seeds modes. The supplied snapshot has no row manifest, so
the exact 14 differences cannot be attributed to individual IDs.

## 13.2 Registry

As user GET `/api/studio/items?type=skill&source=project&q=Review`.
Expect exactly two Review items owned by admin with project scope, source
project, version 1 and editable false. Compare their projectIds with
GET `/api/projects`. Alpha has `skill:mode:demo-review-alpha:check` and
Beta has `skill:mode:demo-review-beta:check`.
GET `/api/studio/items/skill:mode:demo-review-private:check` returns 404.
As demo-outsider in the same team the private GET succeeds, and the project
query returns no items.

## 13.3 Intent examples

GET `/api/studio/items/scenario:builtin:cart` without a mode filter.
Expect three examples for “Добавь товар в корзину” with environments store,
preview and development. Compare goal, object, allowedActions, tools,
contraindications, requiredInputs and expectedResult. Only the store example
targets a customer cart. The other examples test persistence and change code.

## 13.4 Search

Repeat the curl search with cart, basket, положить в корзину, корзиной,
Shopping cart, ecommerce and scenario:builtin:cart. Expect scenario:builtin:cart
in each result and nonempty matchedTerms for highlighting as plain text.
The full ID selects the specific record. Search for a private skill after
revoking its grant and expect no match for its unique text.

## Search requests for 13.5–13.10

Use the same BASE and TOKEN as above. These helpers only read the catalog.

```sh
studio_search() {
  curl -fsS -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
    "$BASE/api/studio/search$1" --data "$2"
}
studio_lookup() {
  studio_search /mcp "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/call\",\"params\":{\"name\":\"$1\",\"arguments\":$2}}"
}
```

For isolated checks including revoked grants, a failed scorer, cyclic links and
verified personal history, run
`npm run test:files -- apps/server/src/routes/studioSearch.test.ts apps/server/src/routes/studioCart.test.ts`.

## 13.5 Semantic and text search

```sh
studio_search '' '{"q":"Положить товар в корзину"}'
studio_search '' '{"q":"Реализовать кнопку Положить товар в корзину"}'
studio_search '' '{"q":"basket"}'
```

Expect store and development goals respectively. Compare the effect and
reasons of scenario:builtin:cart. Basket still finds the text match with no model.

## 13.6 Dependencies and versions

```sh
studio_lookup dependencies '{"id":"scenario:builtin:cart","environment":"preview"}'
studio_lookup compatibility '{"id":"scenario:builtin:cart","environment":"preview","version":"old"}'
```

Read result.content[0].text as JSON. Expect preview browser, test product,
preview URL and a sandbox quantity check without file access. The second
result reports version_mismatch. Repeat with the returned current version
and expect compatible true. The cycle fixture checks a two-node loop.

## 13.7 Personal experience

Run one request per account, changing TOKEN between calls.

```sh
studio_search '' '{"q":"закинь в тележку","storeId":"one","productId":"tea"}'
studio_search '' '{"q":"закинь в тележку","storeId":"two","productId":"coffee"}'
studio_search '' '{"q":"закинь в тележку","mode":"make"}'
```

Both store cards check a quantity increase by one. Each parameters object
contains only that buyer's selection. The third response asks for a product
and offers a sandbox check without either store. With memory enabled the
13.7 cart test verifies one previous success, zero for another account or
surface, and zero after pausing memory. No previous product is reused.

## 13.8 Filters and short cards

```sh
studio_search '' '{"q":"cart","environment":"store","type":"scenario","maxCostUsd":0}'
studio_search '' '{"q":"cart","environment":"preview","type":"scenario","maxCostUsd":0}'
studio_search '' '{"q":"cart","environment":"preview","model":"test:small","minQuality":1}'
```

Compare goal, conditions and effect. Preview says Sandbox only. The cart stays
unchanged. On a fresh account the quality threshold excludes the untested
cart. A scenario with a nonempty model list must include the selected model.

## 13.9 Read-only model access

```sh
studio_search /mcp '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
studio_lookup search '{"q":"cart","limit":20}'
studio_lookup examples '{"id":"scenario:builtin:cart","environment":"store"}'
studio_lookup describe '{"id":"skill:mode:private:check"}'
studio_lookup access '{"id":"missing"}'
```

Expect six tools, at most five brief matches, one store example and the
same item_not_found error for private (13.2 reader) and unknown IDs.
Repeat after revocation. No body, credentials or execution result is returned.

## 13.10 Eligibility before ranking

```sh
studio_search '' '{"q":"cart code review","environment":"store"}'
```

Expect the store cart without Code review or project edits. Inspect stats
and reasons. The ranking test compares one success with 95 of 100 successes
and checks that extra latency and cost lower an otherwise equal score.
The full ID selects the specific record. As user search with
`?type=skill&q=ReviewMarkeralpha` and expect only Alpha. Replace alpha
with beta and expect only Beta. Search for ReviewMarkerprivate and expect
no items. As demo-outsider that last search returns the private Review.

## Cart search setup for 13.12–13.15

Use the knowledge demo and team owner from the local shop section of
[studio-demo](../studio-demo.md). In the same origin browser console set
`headers` to the Authorization and tenant headers of a successful Studio
request. Keep credentials local. Replace PROJECT with a team project ID.

```js
const send = async (url, body) => {
  const r = await fetch(url,{method:'POST',headers:{...headers,'Content-Type':'application/json'},
    body:JSON.stringify(body)})
  const data = await r.json()
  console.log(r.status,data)
  return data
}
const base = {page:'preview',selection:{productId:'book'},search:{query:'add cart',tabId:'one'}}
const cart = changes => send('/api/studio/stages/add-to-cart',{...base,...changes})
const scenario = (id,tools) => ({id,title:id,when:'add cart',skills:['check'],
  inputs:[],steps:['step'],tools,models:[],done:'done'})
const create = async scenarios => (await send('/api/shared-modes',{
  name:'Choices '+Date.now(),assistantMode:'workspace',instructions:'Check the cart',grants:[],
  capabilities:{instructions:[],dispatcher:{enabled:false,model:''},
    skills:[{id:'check',when:'check',title:'Check',text:'Selected skill',tools:[]}],scenarios}
})).mode.id
```

## 13.12 Dynamic loading

1. Run `const plan = await cart({})`. Expect planned, search.status selected,
   versioned components for addOne and positive contextBytes.
2. Run `const run = {operationId:crypto.randomUUID(),search:{...base.search,selectionId:plan.search.selectionId}}`.
   Try `await cart({...run,search:{...run.search,tabId:'two'}})`,
   `await cart({...run,page:'store'})` and `await cart({...run,projectId:'PROJECT'})`.
   Expect 409 stale_selection and no cart change. The store response identifies
   the new target. Repeat without operationId and selectionId to replan.
3. Run `await cart(run)` in the original context. Expect verified and a delta of one.
   Repeating the operation keeps the quantity unchanged.

## 13.14 Gaps and access

1. Run `await cart({selection:undefined})`. Expect clarify with missing product only.
2. Run `await cart({goal:{target:'edit'},projectId:'inaccessible'})`. Expect 403
   without a preview fallback or gap. Check the shop quantity.
3. Run `const empty = await create([])` and `await cart({mode:empty})` twice.
   Expect catalog_gap with the same gapId and no loaded components.

### Revoke a project grant on the minimal stand

Use two browser profiles with **[Demo] Studio** active. Define the cart
helpers above in each profile with its own headers. The Projects app is
disabled. Alpha already grants the workspace mode demo-review-alpha to
members. It contains a skill but no matching scenario.

1. As admin POST `await send('/api/studio/demo/alpha-access',{enabled:true})`.
   Copy the returned projectId. A team member has no automatic project
   grant, even with the system admin role. Only the project owner can edit.
2. As demo-moderator run the following with Alpha's ID.

```js
const alpha = {projectId:'PROJECT', mode:'demo-review-alpha'}
const gap = await cart(alpha)
const readGap = () => fetch('/api/studio/stages/add-to-cart/gaps/' + gap.gapId,
  {headers}).then(r => r.status)
await readGap()
await cart({...alpha, mode:'chat'})
```

3. Expect catalog_gap with empty components, then 200, then 403
   cart_text_only in project chat. Repeat the workspace request for the
   same gapId. Admin's request produces a separate gap. Reading another
   user's gap returns 404.
4. As admin run `await send('/api/studio/demo/alpha-access',{enabled:false})`.
   In the moderator profile repeat `await readGap()` (404) and
   `await cart(alpha)` (403, no gapId). Alpha disappears from GET
   `/api/projects`. No cart quantity changes during this sequence.

## 13.15 Paired feedback

```js
const mode = await create([scenario('live',[]),scenario('first',['preview_click']),scenario('second',['preview_read'])])
const change = feedback => cart({mode,search:{...base.search,feedback}})
await change({version:0,labels:{store:'first',preview:'second'}})
await change({version:0,labels:{store:'live',preview:'second'}})
await cart({mode})
```

Expect 422 for the preview-only store label. The valid pair returns version 1,
store live → live and preview first → second. Replanning loads second and
Selected skill without first. With `await cart({mode,projectId:'PROJECT'})`
expect version 0 and first. For account isolation, use a direct user grant
in create before applying feedback. Repeat the same query as that member
with the same mode ID and expect version 0 and first.
As the original owner run `await change({version:1,rollback:true})`.
Expect version 2, null correction and first restored. A repeat with version 1
returns 409.

## 13.16 Load and context trials

Use an admin session for this CPU-intensive diagnostic. Repeat with sizes 30
and 250000 to compare the same query at both limits.

```sh
curl -fsS -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"size":250000}' "$BASE/api/studio/search/benchmark"
```

1. Expect HTTP 200, accepted true, firstAccuracy and recallAtFive both 1,
   extraItems 0 and correctClarifications 1. Compare elapsedMs per trial
   and overall. The first choices total an estimated USD 0.007 from synthetic
   costs. The diagnostic only plans actions and uses local ranking.
2. All generated skills have the name "Add to cart". Direct and project
   grants leave 7827 visible to user 0 at maximum size (15 at minimum).
   Check topFive IDs for skill:0:store:, skill:0:preview: and
   skill:0:development: in the first three trials respectively.
   The final user-switch trial must return only skill:1:store: IDs.
3. Ambiguous must ask which target, with no results and null ranking scores.
   Reject any nonempty violations list or foreign action. Development allows
   project editing followed by preview verification only.
4. Expect 400 for size 250001 and 403 with the developer session.
   Run `npm run test:files -- apps/server/src/routes/studioSearch.test.ts`
   to also check rejection of a store action in a preview plan.
