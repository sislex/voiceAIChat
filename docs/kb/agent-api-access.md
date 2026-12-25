---
updated: 2026-12-25
checked: 379bb776d
title: External agent access through API tokens
areas:
  - packages/shared/src/protocol.ts
  - apps/server/src/routes/rest.apiTokens.test.ts
  - apps/server/src/server.ts
---

# External agent access through API tokens

## API моделей

A models API token has `access: "models"` and a required workspace `tenantId`.
The shared Identity creation contract is
`POST /api/session/api-tokens {name, ttlDays, access:"models", tenantId}`;
listing returns token metadata including tenantId, and DELETE by sid revokes it.
Identity owns membership checks, token issuance and one-time secret display.
Until the Identity release supports issuance of this scope, use an existing
`access:"full"` API token; Core does not mint or reinterpret a user-supplied scope.

Core consumes verified Identity `access`, `sid` and `tenantId` metadata.
Absent access is treated as full for compatibility with older Identity releases.
The legacy signed-session path resolves metadata through the Identity session
port, never through an unverified JWT payload. A models token is accepted under
`/api/model-runner/v1/` and `/api/speech-runner/v1/`; the global preHandler and shared authenticator
return 403 `{error:"token_scope_denied"}` on other Core routes, including
conversations, token management and personal usage. Use the owner's ordinary
session or full token to inspect `GET /api/me/usage`: its `tokens` array groups
confirmed model-API spending by sid and tenantId in integer micro-USD.

Both models and full tokens require Bearer authentication for model execution.
The opt-in raw provider API accepts the same verified scopes at
`/api/model-runner/v1/provider/anthropic/*` and `/api/model-runner/v1/provider/openai/*`;
other scopes receive 403. Anthropic additionally accepts `x-api-key` when no
Authorization header is present. Core normalizes it to Bearer before Identity
verification; tenant binding and membership checks remain the same.
Enable with `VC_MODEL_API_PROVIDER_PROXY=true`, configure `VC_LLM_RUNNER_URL`
and its service token. The runner must advertise `capabilities.providerProxy`.
The separate concurrency limit defaults to 8 (`VC_MODEL_API_PROVIDER_CONCURRENCY`).
Caller credentials are stripped before forwarding; usage is charged to the
verified token owner through the existing Billing outbox.
CLI-facing base URLs are `<core>/api/model-runner/v1/provider/anthropic`
and `<core>/api/model-runner/v1/provider/openai`. Core preserves the suffix and
query rather than choosing a subscription-specific provider endpoint; login and
provider-specific routing belong to the runner. A local capture using installed Claude Code 2.1.332 and codex-cli 0.172.0
confirmed: Claude sends `POST /v1/messages?beta=true` beneath its base URL,
Bearer authorization, `anthropic-version` and `anthropic-beta`; Codex with a custom
Responses provider sends `POST /responses` beneath its base URL with Bearer
authorization. Consequently the Core-visible paths are
`provider/anthropic/v1/messages?beta=true` and `provider/openai/responses`; Core
forwards those suffixes rather than translating one provider contract into another. The probe used isolated configuration and a dummy credential,
and deliberately returned HTTP 400 without reaching a provider.
These settings match the [Claude gateway documentation](https://code.claude.com/docs/en/llm-gateway-connect)
and [Codex configuration reference](https://developers.openai.com/codex/config-reference/).
Subscription-specific ChatGPT upstream routing remains the runner's responsibility
and was not exercised with production credentials.
A models token uses its bound tenant (with a membership check if it differs from
the current account context); full uses the user's active tenant. Caller tenant
headers cannot change this selection. The body cannot select the billed user or
CLI profile. The private runner credential never leaves Core.

See [API models transport and accounting](llm.md#api-моделей) for endpoints,
limits, HTTP errors and the default tool-free policy. An opt-in provider transit
and per-token grant can relay the application's own MCP tools; it does not grant
access to the provider's machines or bypass the token's REST scope. Full-token transport is covered
against the pinned Identity package; models metadata is covered by a simulated
Identity response/session until its issuing release is installed.


A space token can also request [Web tools](llm.md#web-tools-in-chat-turns)
from a configured provider. The provider derives the user from the token,
ignores caller-supplied Web URLs and charges search to that account.

## Speech API authority

The opt-in [speech proxy](stt-tts.md#speech-api-proxy) accepts models/full Bearer
tokens with the same verified tenant binding. Each kind additionally requires
`voice.stt` or `voice.tts`. For pinned Identity versions that recognize only the
model prefix, Core authenticates speech against the equivalent model health
authority, then checks the speech tariff. This grants no conversation or machine
access. Speech call auditing records the owner and token ID without content;
it does not use model token monetary settlement.

## Obtain and manage a token

In the Identity account UI, open the API tokens section, choose a name,
expiration and access level, and copy the newly created token. Keep it in a
secret store: listing tokens returns metadata, not the token value. UI delivery
belongs to the separately published Identity/Core UI artifacts.

An authenticated user session can also call `POST /api/session/api-tokens`
with `{ "name": "External agent", "ttlDays": 365, "access": "full" }`.
The response is `{ token, item }`, with the revocation identifier in `item.sid`.
Administrators with `users:manage` can manage another user's tokens through
the same route with `?user=<URL-encoded username>`; the token acts as that user.
Cookie-authenticated management mutations still require `x-vc-csrf`.

`GET /api/session/api-tokens` returns `{ tokens }` metadata.
`DELETE /api/session/api-tokens/:sid` revokes a token; administrators use the
same `?user=` selector for another user. API tokens cannot create or revoke
API tokens (403); use an ordinary authenticated session for management.

## REST and WebSocket access

Stand leases also accept `Authorization: Bearer <token>` on HTTP requests and
WebSocket upgrades, using full-access API tokens or session credentials. The
lease owner and project membership (or current user-stand target) gate protected
requests, with a 15-second positive cache for the exact Cookie/Authorization pair.
Read-only API tokens cannot access an interactive stand, including its GETs.
Core strips Authorization before opening the stand tunnel and preserves isolated
`sxs_<leaseKey>_` cookies. See [stand access](server-internals.md#dev-stand-access-proxy).

Send `Authorization: Bearer <token>` on Core REST requests. No cookie or
`x-vc-csrf` is needed for this bearer authentication, including write requests.
For example, read `/api/me/profile`; administrators can read `/api/admin/users`.
For WebSocket access, pass your API token in the WebSocket URL query parameter named `token`.
Use HTTPS/WSS and keep the query token out of logs and shared URLs.

The Core route map is the `REST` object in `packages/shared/src/protocol.ts`;
token management uses `REST.sessionApiTokens` and `REST.sessionApiToken(sid)`.
Board service routes and their contracts are documented by the Kanban owner
in `kanban:README.md` (its `docs/kb` index; see [module ownership](modules.md)).
Delivery Control uses `/integrations/v1` with its separate project integration
tokens and scopes; see [project integration tokens](data-auth.md#project-integration-tokens).
User API tokens do not replace those integration credentials.

## Ограничения

- A token acts as its user, with that user's current role and project membership.
- The `read` access mode restricts only HTTP methods: GET, HEAD and OPTIONS.
- Token expiration is fixed; activity does not extend it.
- An API token cannot issue another API token; creation requires an ordinary authenticated session.

## Limits, permissions and revocation

Names contain 1–80 characters. `ttlDays` is an integer from 1 to 3650,
defaulting to 365. Expiration is fixed and activity does not extend it.
`access` is `full` by default; `read` permits only GET, HEAD and OPTIONS
and rejects mutations such as `PUT /api/settings` with 403. Do not assume
read-only tokens authorize WebSocket commands merely because a handshake is GET.
Full tokens retain the user's current role, account policy and resource
permissions; they grant no additional access.

Revoked tokens return 401 on subsequent authenticated requests. API sessions
are hidden from device lists but are covered by logout-all, panic and
administrative session revocation. Identity owns token storage and lifecycle;
Core tests its public REST/WS integration in
`apps/server/src/routes/rest.apiTokens.test.ts` against the pinned Identity
archive that provides `/api/session/api-tokens`.

## Speech from a browser on another site (2026-12-22)

A third-party page can call the speech proxy directly (demo integrations such as the Piara AI chat):

- `VC_SPEECH_CORS_ORIGINS` (comma-separated) lists origins allowed **only** for `/api/speech-runner/v1/...`.
  They get `Access-Control-Allow-Origin` without `Access-Control-Allow-Credentials`; every other API path keeps
  answering `origin_denied`, so cookies of a signed-in Sislexa user are never usable from that page.
- Browsers cannot set `Authorization` on a WebSocket. A speech socket may offer the models token as the
  subprotocol `sislexa-bearer.<token>` after a plain protocol (`new WebSocket(url, ['sislexa-stt',
  'sislexa-bearer.' + token])`); Core turns it into the `Bearer` header before the usual models-token checks
  (`speechSocketBearer` in `apps/server/src/auth/modelTokens.ts`) and the server selects the first protocol,
  so the token is not echoed. Tokens never travel in the URL, which proxies and access logs record.
- The token is visible to whoever uses that page: issue a dedicated models token for the demo and revoke it after.

