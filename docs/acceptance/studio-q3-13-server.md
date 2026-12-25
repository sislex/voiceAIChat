# Studio Q3 section 13 server acceptance

Use the base stand in [studio-demo](../studio-demo.md) or an authenticated
Core instance. Send GET requests with the active user's Bearer token.
For example, set BASE to the Core origin and TOKEN to the session token.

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

Use the 13.2 test fixture or grant a developer membership in two projects
whose separate workspace modes each contain a skill named Review.
Keep a third such mode private to another owner.
GET `/api/studio/items?type=skill&source=project&q=Review` as the developer.
Expect distinct IDs and projectIds, owner, project scope, source, version and
editable false. In the test the IDs are skill:mode:first:check and
skill:mode:second:check. GET `/api/studio/items/skill:mode:private:check`
returns 404 and the private skill is absent from search.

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
