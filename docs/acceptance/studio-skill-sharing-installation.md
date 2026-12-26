# Studio skill sharing acceptance

Use GET `/api/studio/skills/status` with an authenticated session before loading
Administration. Expect HTTP 200 and private, no-store caching.

- With no settings or explicit `off` even with an allowlist, expect
  `{"mode":"off","enabled":false,"moderator":false,"reason":"installation_disabled"}`.
  Show “Обмен навыками выключен настройкой установки” and skip the admin request.
- Set `tenants` with an allowlist. Only listed accounts have access. Others receive
  `tenant_not_allowed`. An empty list yields `installation_disabled`. Remove the mode
  and keep the list to check backward compatibility.
- Select `installation` in environment settings and recreate Core. Expect enabled
  access and a null reason for all users. Only admins have moderator access.
  Submit a tested personal skill without a tenant. As a different tenantless admin,
  verify on two fresh tasks with strong and configured weak models, then publish.
  Check the library as another user with and without a tenant.
- Switch to tenants. Check that the installation publication and its history are
  inaccessible. Submit a tenant review and switch back. The tenant review must
  be absent from the installation queue. Personal drafts remain private.

Automated coverage lives in `apps/server/src/routes/studioSkills.test.ts`
and `packages/shared/src/environmentV2.test.ts`.
