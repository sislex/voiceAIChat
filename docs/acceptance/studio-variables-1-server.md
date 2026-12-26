# Studio variables and secrets, server acceptance

Use an isolated Core instance with VC_STUDIO_SECRET_KEY set to 64 random hex
characters. Set BASE to its origin, TOKEN to an authenticated admin bearer token.
Use the synthetic marker below only. Start with an unused name.

```bash
url="$BASE/api/studio/variables"
auth="Authorization: Bearer $TOKEN"
json="Content-Type: application/json"
body='{"scope":"personal","name":"API_KEY","kind":"secret","value":"demo-marker","expectedVersion":0}'
curl -i -H "$auth" -H "$json" -d "$body" "$url"
curl -i -H "$auth" "$url?scope=personal"
```

Expect 200, version 1 and hasValue true. Copy the returned id to ID.
The list wraps rows in items. Neither response contains value for the secret,
ciphertext or the marker. Repeating POST returns 409. Repeat with a lowercase
name for 400. Check the same omissions in errors and Core logs.

```bash
curl -i -X PUT -H "$auth" -H "$json" -d '{"expectedVersion":1,"value":"demo-replacement"}' "$url/$ID"
curl -i -X PUT -H "$auth" -H "$json" -d '{"expectedVersion":1,"value":"demo-stale"}' "$url/$ID"
curl -i -X DELETE -H "$auth" -H "$json" -d '{"expectedVersion":2}' "$url/$ID"
```

Expect 200 with version 2, 409 and 204. GET must omit the deleted row.
Inspect studio_variable_audit for the ID. Expect create, update and delete
with actor and timestamps and no values.

Repeat the POST and GET with kind variable and the same name in each scope.
Use the scope in JSON and query, adding projectId or modeId in both as applicable.
Use different bearer tokens to check the matrix below. Denied actions return 403.

| Scope | GET | POST, PUT, DELETE |
| --- | --- | --- |
| personal | own rows only | owner |
| project | active members | project owner |
| mode | author or available through grants or built-in access | author or admin |
| system | authenticated users | admin |

Run `npm run test:files -- apps/server/src/routes/studioVariables.test.ts`
for resolver precedence and authenticated decryption. Restart without the key.
POST a fresh secret for 503 and a fresh variable for 200 with its value.
