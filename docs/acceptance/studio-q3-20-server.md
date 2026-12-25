# Studio library server acceptance

Use a fresh [Studio demo](../studio-demo.md) with --studio-dev=true --studio-demo=knowledge. Sign in as admin,
select [Demo] Studio, and use the same Bearer token as the browser's items
request. Run the following in DevTools on the Core origin. Do not copy tokens
into reports. Run the sections in order because the merge changes the list.

```js
const token = prompt('Bearer token without prefix')
const tenant = prompt('x-sislexa-tenant-id for [Demo] Studio')
const call = async (data, path = 'library') => {
  const r = await fetch('/api/studio/' + path, {
    method: data ? 'POST' : 'GET',
    headers: { 'x-sislexa-tenant-id': tenant, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(data)
  })
  return [r.status, await r.json()]
}
const ref = key => ({id:'skill:mode:shared%3Ademo-library:' + key, version:'1'})
const a = ref('first'), b = ref('second'), free = ref('free')
const search = () => call(null, 'items?q=LibraryReplica')
```

## 20.1 Duplicate heads

```js
await search()
await call({action:'preview', source:a, target:b})
await call({action:'merge', source:a, target:b})
await search()
await call(null, 'items/' + encodeURIComponent(a.id))
```

Expect three matches initially, an allowed preview with both access descriptions
and a redirect, then two matches (one canonical pair plus free). The old URL
returns second with first in origins. Repeat the old URL under demo-outsider
using its own token. Expect 404. In separate sessions run the helper with
demo-moderator and demo-outsider (stand password, default 123). Both see
zero LibraryReplica matches. Run `await call(null, 'items?q=ModeratorOnly')`
and expect one item for demo-moderator and none for demo-outsider.
Switch back to admin.

## 20.2 Archive

```js
await call({action:'protect', id:a.id, critical:true, pinned:false})
await call()
await call({action:'archive', item:b})
await call({action:'archive', item:free})
await search()
await call({action:'restore', item:free})
```

In archive, first is critical, second has a scenario dependency and only free
is eligible among these three. Archiving second returns 409. Archiving free
leaves one match. Restore makes it visible again. Archive affects library
visibility only. The original mode and its execution history remain intact.

## 20.3 Dependencies

```js
const links = (id,...targets) => call({action:'links', id, links:targets.map(target=>({target,type:'skill'}))})
await links(a.id,b,ref('lost'),{...free,version:'0'})
await links(b.id,a)
await links(b.id)
const [,report] = await call({action:'check'})
const stale = report.issues.find(i => i.kind === 'incompatible' && i.to === free.id)
console.log(stale.replacements)
await call({action:'replace',id:a.id,previous:free.id,target:stale.replacements[0]})
await links(a.id,ref('lost'))
await call({action:'replace',id:a.id,previous:ref('lost').id,target:free})
await call({action:'check',remove:free.id})
await links(a.id)
await call({action:'check',remove:free.id})
```

The second update reports missing, cycle and incompatible. Clear the cycle
before replacing. The demo catalog contains free v1. Only the link pins v0.
Expect free v1 exactly once, first among at most five candidates, followed by
compatible alternatives. Replacing with that first candidate leaves only the
missing link. Replacement checks the declared type and current version.
Check before removal reports in_use.
After clearing the link both update and check return empty issues. Links are
library dependencies layered over the native mode and scenario graph.

## 20.4 Search

```js
await call({action:'start',limit:1})
await search()
await call({action:'cancel'})
await search()
await call({action:'start',limit:1})
```

The active generation stays unchanged during the partial build and cancellation.
Both searches return two rows. The last start is a controlled interruption
point. Save active, building and copied (1), check lag > 0 and close the tab.
As demo-outsider GET /api/studio/library and expect index.building null.
Reconnect as admin on the same tenant and initialize the helper again.
Keep Core running. GET the checkpoint before issuing another command.

```js
const [,state] = await call()
console.log(state.index)
await search()
await call({action:'step',limit:5000})
```

Expect the saved generations and copied count, and two search results.
Repeat step until lag reaches zero, building is null and active equals the
saved candidate generation. Search still returns two rows. A new start
discards the partial build. If Core itself restarts, its in-memory index
is reconstructed from the catalog and a new start is required.
Use the test command below for the 250,000-row
case. It removes two rows, checks revoked content and changes against both
FTS5 generations, injects a candidate write failure and searches the old index.

## 20.5 Quota and retry

```js
const job = {action:'measure',scope:'personal',quota:1,cursor:null}
const [,first] = await call(job)
await call(job)
await call({...job,cursor:first.cursor})
await call()
```

Expect one unit and a nonzero UTF-8 byte count for the first serialized record.
Retry returns the same checkpoint. The next batch raises chargedUnits to two.
GET jobs retains this cursor and quota. Repeat with the returned cursor until
done. Each request handles at most 5,000 records. Units measure work per record.

## Automated checks

```sh
npm run test:files -- apps/server/src/studio/demoKnowledge.test.ts apps/server/src/routes/studioLibrary.test.ts
```
