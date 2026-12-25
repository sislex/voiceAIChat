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
