# Studio economics server acceptance (19.1–19.4)

Use a running Core server, for example the [base Studio stand](../studio-demo.md).
Sign in and open DevTools on the same origin. Copy the Authorization header value
from a successful Studio request into the local prompt including Bearer. No seed
records or paid calls are required. The endpoint calculates submitted measurements
and does not read or write billing records.

Run once in the browser console.

```js
const authorization = prompt('Authorization header')
const attempt = (costRub, passed = true) => ({ durationMs: 20, calls: 1, tokens: 4, passed, costRub })
const pair = {
  testId: 'read', criteriaId: 'exact', mandatory: true, model: 'm', tariffId: 't',
  withoutSkill: [attempt(15)], withSkill: [attempt(1, false), attempt(2)]
}
const creation = { componentId: 'shared', kind: 'creation', rub: 20000 }
const item = { itemId: 'read', pairs: [pair], forecast: [
  { month: '2026-02', runs: 10000, expenses: [] },
  { month: '2026-01', runs: 0, expenses: [creation, creation] }
] }
const events = Array.from({ length: 10 }, (_, i) =>
  ({ taskId: String(i), route: i < 2 ? 'program' : i < 6 ? 'small' : 'strong' }))
events.push(events[0], { taskId: '5', route: 'fallback' })
const response = await fetch('/api/studio/economics', {
  method: 'POST', headers: { authorization, 'Content-Type': 'application/json' },
  body: JSON.stringify({ events, items: [
    item,
    { ...item, itemId: 'unknown', pairs: [{ ...pair, tariffId: null }] },
    { ...item, itemId: 'cheap', pairs: [{ ...pair, withSkill: [attempt(1, false)] }] },
    { ...item, itemId: 'loss', pairs: [{ ...pair, withSkill: [attempt(16)] }] }
  ] })
})
console.log(response.status, await response.json())
```

Expect HTTP 200. Expand the response.

1. **19.1** For read, the two arms share test, model, tariff and criterion.
   Without skill costs 15 RUB. With skill costs 3 RUB including failure and recovery
   (40 ms, 8 tokens, 2 calls, successRate 1). actualSavingsRub is 12.
   For unknown, unknownTariff is true and actualSavingsRub is null.
2. **19.2** Read's forecast lists January before February. January creation is
   20000 once and cumulativeRub is -20000. February grossRub is 120000.
   forecast.netRub is 100000 and paybackMonth is 2026-02. Each row has creation,
   testing, storage and maintenance expenses. Conflicting prices for the same
   component within one month return HTTP 400.
3. **19.3** Read has sampleSize 1 and measured savings of 12, separate from the
   forecast. Only read appears in profitable and promising. Only loss appears
   in unprofitable. Cheap saves 14 but has mandatoryFailed and qualityWarning
   true and recommended false.
4. **19.4** replacement reports 10 tasks, programPercent 20, smallPercent 30,
   fallbackTasks 1 and fallbackPercent 10. The duplicate event leaves the task
   count unchanged. Task 5 returned to a strong model and is excluded from small.
