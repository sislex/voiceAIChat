---
title: Деплой: Docker, HTTPS, прод-сервер, env
aliases:
  - core:deploy.md#стенд-за-3-шага
  - core:deploy.md#public-minimal-build-sislexaby
  - core:deploy.md#studio-demo-project-access-and-table-controls
areas:
  - apps/server/src/github/service.ts
  - scripts/minimal.mjs
  - scripts/minimal.test.mjs
  - scripts/public-build.mjs
  - scripts/public-build.test.mjs
  - scripts/stand.mjs
  - scripts/stand.test.mjs
  - scripts/dev-stand-local.mjs
  - scripts/dev-stand-local.test.mjs
  - scripts/application-frontend-server.mjs
  - scripts/prod/test_environment_stands.py
  - scripts/prod/test_environment_scripts.py
  - scripts/prod/test_compose_env.py
  - scripts/prod/compose_env.py
  - scripts/contracts-release.mjs
  - scripts/contracts-release.test.mjs
  - scripts/release-train.mjs
  - scripts/release-train.test.mjs
  - scripts/release-train-run.mjs
  - scripts/release-train-run.test.mjs
  - scripts/dev-gateway.mjs
  - scripts/dev-component.mjs
  - scripts/release-version.mjs
  - scripts/prod/environment-files-snapshot.sh
  - deploy/compose.stand.yml
  - scripts/prod/environment_stand.py
  - scripts/prod/environment-provision.sh
  - scripts/prod/environment-remove.sh
  - scripts/delivery-release.mjs
  - scripts/delivery-release-lock.py
  - scripts/delivery-release-command.py
  - scripts/browser-ui-release.mjs
  - scripts/prod/ui-deploy.sh
  - scripts/prod/ui-delivery.py
  - apps/server/src/browserUi
  - Dockerfile
  - docker-compose.yml
  - docker-entrypoint.sh
  - Caddyfile
  - .dockerignore
  - scripts/prod/deploy.sh
  - scripts/prod/release-manager-deploy.sh
  - scripts/prod/owner_image_switches.py
  - scripts/prod/local_image_pins.py
  - scripts/prod/rebuild-when-idle.sh
  - scripts/prod/install.sh
  - scripts/affected-check.test.mjs
  - apps/server/src/config.ts
  - apps/server/src/server.ts
  - apps/server/src/deploymentApplications.ts
  - apps/server/src/studio/demo.ts
  - apps/server/src/studio/demoBackup.ts
  - apps/server/src/studio/demoKnowledge.ts
  - apps/server/src/studio/demoRoutes.ts
  - apps/server/src/db/database.ts
  - apps/server/src/db/repos/memory.ts
  - apps/server/src/kb/kbMcp.ts
  - apps/server/src/routes/admin.ts
  - packages/shared/src/kb.ts
---

## Native Studio demo for knowledge, memory, and protection

The minimal native development supervisor accepts `--studio-demo=knowledge`, `change`, and `restore` together with `--studio-dev=true` and test users. `knowledge` creates the idempotent acceptance fixture, `change` advances its skill dependency so the published skill becomes stale, and `restore` restores the fixture's isolated pre-erasure SQLite copy. These modes are rejected outside the `dev` command, in production, in containers, or on a non-loopback public URL. The exact startup and browser acceptance sequences are maintained in [`../studio-demo.md`](../studio-demo.md); the option validation and preparation flow are in [`../../scripts/public-build.mjs`](../../scripts/public-build.mjs).

The fixture gives Identity's test tariff `projects.use`, but it does not enable the Projects application. Core admits only the exact `GET /api/projects` through the disabled-application guard, and the native demo handler returns only the two fixture project IDs and names visible through the signed-in user's active demo-team membership and project membership. Every other Projects path, including writes and per-project reads, remains disabled. See [`../../apps/server/src/deploymentApplications.ts`](../../apps/server/src/deploymentApplications.ts) and [`../../apps/server/src/studio/demoRoutes.ts`](../../apps/server/src/studio/demoRoutes.ts).

Authentication remains in the separate Identity store. Studio skill and knowledge owners may exist only in external Identity, so their Core tables store owner names without a foreign key to local `users`; deleting a local user still removes matching revisions through cleanup triggers. Demo owner preparation creates Identity users needed by the fixture and does not copy login credentials into Core. The stand password is created and checked by Identity. See [`../../apps/server/src/studio/demo.ts`](../../apps/server/src/studio/demo.ts), [`../../apps/server/src/db/database.ts`](../../apps/server/src/db/database.ts), and [`../../scripts/public-build.mjs`](../../scripts/public-build.mjs).

The forgetting exercise uses `<core-db>.demo.sqlite` and its normal sibling `.memory-deletions` journal, rather than the main Core database. On the first run it copies the database while the single demo fact is active and then forgets it. `--studio-demo=restore` replaces only that disposable database from the backup and leaves the deletion journal intact. Every persistent `VoiceChatDb` constructs a `MemoryJournal` (the sibling journal by default), initializes the database, and then calls `MemoryRepo.reapplyDeletions()` through `ready`; replay verifies the stored journal key and erases every recorded owner/fact tree transactionally. The fixture fails startup if lookup or search finds the restored fact, while `GET /api/studio/demo` exposes `backup.id`, `restored`, and `matches` for browser verification. See [`../../apps/server/src/studio/demoBackup.ts`](../../apps/server/src/studio/demoBackup.ts), [`../../apps/server/src/db/database.ts`](../../apps/server/src/db/database.ts), and [`../../apps/server/src/db/repos/memory.ts`](../../apps/server/src/db/repos/memory.ts).

## Studio skill sharing

Core reads `VC_STUDIO_SKILL_TENANTS` as a comma-separated allowlist of
tenant IDs for sharing and receiving skills. Obtain IDs from Identity.
`VC_STUDIO_WEAK_MODELS` lists comma-separated resolved Lab model names.
Empty defaults disable sharing and prevent weak-model confirmation.
See [skill moderation](protocol.md#skill-proposals-and-moderation).

## Speech (optional)

Set `VC_SPEECH_API_PROXY=true` in the providing Core Compose environment to expose
configured speech runners through API tokens. See [speech API proxy](stt-tts.md#speech-api-proxy)
for authentication, transport and limits. Minimal dev and Docker builds with
`PUBLIC_CHAT_MODEL_API=true` discover speech from model health and reuse the model
token; unavailable discovery does not fail startup. Explicit speech settings in
state `.env` take precedence, including empty values.

## Raw model provider proxy

The Core Compose service passes `VC_MODEL_API_PROVIDER_PROXY` (default false),
`VC_MODEL_API_PROVIDER_CONCURRENCY` (default 8), `VC_MODEL_API_CONCURRENCY`
(simultaneous model API turns per token, default 4), and `VC_LLM_RUNNER_URL`
(default `http://runner-work:8790`). It uses `VC_LLM_RUNNER_TOKEN` for private
runner authentication and requires the runner's `capabilities.providerProxy`.
Enabling the flag alone does not add that capability to an older runner.
See [the provider transport and billing contract](llm.md#api-моделей).

## Release owner image verification

For a host-built Storage release, update `deploy/storage-release.json` in the
selected Core checkout. Set `release` to the exact Core release version,
`commit` to the full Storage Git SHA, `previousId` to the running Storage
Docker image ID and `imageId` to the ID built on that host by
`scripts/prod/storage-image-build.sh`. These IDs are host-specific.
Release-manager uses `sislexa-storage:<first 12 commit characters>` without
a registry pull. It accepts the previous or already upgraded container, checks
the target ID and effective no-build/no-pull override, then verifies the live
container after activation. Other releases retain normal running-image pins.
For a deliberate rollback select a release with a reverse plan and verify the
old image is available under its local commit tag. Removing the plan alone
does not roll back a running service.

`scripts/prod/release-manager-deploy.sh` preserves the selected target commit and
version before sourcing `production.env`, then exports the installed release's
former `VC_RELEASE_EXPECTED_COMMIT` as `VC_RELEASE_PREVIOUS_COMMIT` and its
checkout as `VC_RELEASE_PREVIOUS_REPO`. `owner_image_switches.py` tries that
installed identity first. It then searches newest-first through deploy-operation
records: `previousCommit` for the operation whose requested commit is the selected
target, or `observedCommit` from a succeeded operation for the installed checkout.
Every candidate must resolve to a local Git commit. The running Core container's
`VC_RELEASE_COMMIT` is only the final fallback, and the accepted source is logged
to stderr. Unknown previous identity stops deployment with an explicit warning
before owner image pinning rather than reporting `release-moved images: none`.

After Compose `up`, release-manager deployments run `local_image_pins.py
--verify` against the effective Compose configuration before the Core HTTP health
loop. Success requires every non-Core container's configured image reference to
equal the effective Compose reference and its running Docker image ID to equal
the local ID currently addressed by that reference. A missing container, changed
local tag, stale reference, or stale ID fails deployment with a `health_check`
diagnostic. Effective pins preserve independently deployed services and operator
overrides while release-moved immutable owner images use the new release
references.

## Make window recovery rollout

Deploy matching Make, Core and Playwright Reader/browser-runner implementations
for [stand window recovery](features/make-browser.md#stand-window-recovery).
Core's liveness callback sends a status command with an empty incarnation; the
runner must support that read-only probe. The new Core wiring adds no environment
setting. Verify the paired release locally by restarting browser-runner with a
stand window open and asking Make to continue a browser action.

The Core merge does not upgrade the installed Make 1.8.33 / Reader 1.2.8
archives. Their `release-source.json` identifies `d36540d7` / `f70c70d5`;
the installed Reader has no one-retry recovery loop or GET session-status route.
Keep Core contract readiness separate from acceptance of the paired owner
release, including Make's assistant tool and UI refresh.

## Headed runner release configuration

`docker-compose.yml` forwards `VC_BROWSER_WINDOW_RUNNER_VERSION` and `VC_BROWSER_WINDOW_RUNNER_ARCHIVE_URL` to Core. Both are required to send `browserWindow.ensure`; missing configuration retains the Reader fallback. Caddy routes window start, `/api/browser/window-status`, and browser-session DELETE to Core on both public and internal hosts. It does not expose `/internal/browser-window` publicly. The user-machine runner installation belongs to the Agent; see [headed windows](features/make-browser.md#headed-windows-on-the-users-machine).

The selected runner descriptor must match `VC_BROWSER_WINDOW_RUNNER_VERSION`
and the agent's versioned installation directory/marker. Release the updated
browser-runner with a new version and configure its archive URL: replacing an
archive under an already installed version does not force the Agent to reinstall.
The Compose server-side browser image is separate from this user-machine archive.

The descriptor must carry `version` and `installationPath`; runner 1.2.5 wrote
only `{port, token, pid}`, so Core skipped it and window starts fell through to the
server runner (`503 browser_windows_disabled`). Production uses 1.2.6 or newer
(`sislex/browser-runner-releases`, set in the production `.env` on 2026-12-04).
Diagnose with `cat ~/.sislexa/browser-window-runner.json` on the user's machine.

## Стенд за 3 шага

1. Install Node 22+, Git, GitHub CLI and PostgreSQL client tools on macOS,
   Linux or WSL. Run `gh auth login && gh auth setup-git` for private repositories.
2. Run `npm run stand:create` once to generate `.stand/.env` (mode 600).
   Fill/review that file: PostgreSQL server URL without a database, UI/service
   ports, and optional model credentials. Leave `SISLEXA_STAND_PG` empty to use
   Docker `postgres:17`, bound to loopback at port base + 899. An unreachable
   configured server also falls back to Docker; its private connection is then
   remembered in `.stand/private/postgres.json` until destruction.
3. Run `npm run stand:create` again. It installs Core dependencies and clones
   missing owner repositories from `dev` into `.stand/repos` using GitHub CLI,
   installs their locked dependencies and Playwright Chromium, and starts services.
   Core runs directly from the current checkout. No `~/sislexa-dev` is needed.

A fresh Identity clone has no built login and account pages, and its server refuses to start without them. `stand:create` therefore runs the owner build step from `ownerPrebuilds` in `scripts/stand.mjs` (Identity: `npm run build:ui`) after installing dependencies, after `stand:update`, and whenever the built pages are missing. Core's model API logs the reason of a failed run as `[model-api] run failed`; the caller only receives an exit frame. A stand without model settings still starts: `portableRunner` gives its services a closed local runner address (`UNCONFIGURED_RUNNER_URL`), because Kanban refuses to boot without one; a model call then fails at once and the launcher prints «модели не настроены».

`package.json` maps `npm run stand:create` to `node scripts/stand.mjs create`.
The first invocation only creates `.stand/.env` and returns; after the operator
fills that file, the second invocation validates the configuration and starts the
stand. In particular, a configured `SISLEXA_MODEL_API_URL`/`SISLEXA_MODEL_API_TOKEN`
pair is checked against `<url>/v1/models` before any stand service starts.

Repeated `stand:create` runs reuse existing `dev` clones and reinstall a repository
only when its `package-lock.json` digest changed or `node_modules` is absent. The
current Core checkout is never cloned; its own dependency stamp follows the same
rule. Thus the second and later runs are the normal idempotent start path, while
`stand:update` is the explicit fast-forward-and-restart operation.

The default profile runs Identity, Core, Core UI, Kanban, Make and its frontend,
plus Billing and Analytics (managed component dependencies). `--full` or
`SISLEXA_STAND_FULL=1` adds the remaining `dev:stand` services. The profile and
database name are remembered in `.stand/settings.json`; explicit
`SISLEXA_STAND_FULL=0` selects the basic profile again. The default database name
includes a hash of the checkout path to keep separate checkouts isolated.

`stand:start` prepares/reuses the stand, `stand:status` reports its processes,
and `stand:stop` stops its processes and managed Postgres container.
`stand:update` stops services, fast-forwards every checkout from `origin/dev`
(refusing checkouts on another branch), refreshes changed dependencies and starts
again. `stand:destroy -- --yes` stops services, drops only this stand's database,
removes its Docker container and deletes `.stand/` contents except `.env`.
Without `--yes`, it fails before reading configuration or changing files.

The optional `fixtures/stand/seed.sql` is restored using `psql` with error-stop
and a transaction. Without it, services migrate an empty database. Identity
bootstraps `admin`; stand users receive `SISLEXA_STAND_USERS_PASSWORD` (default
`123`). Generated credentials, logs, data and process records stay in `.stand/`.
Do not reuse production credentials or a production database.

Set both `SISLEXA_MODEL_API_URL=https://<production-core>/api/model-runner`
(without `/v1`) and `SISLEXA_MODEL_API_TOKEN` in `.stand/.env` to use a
production workspace model token. The stand maps them to both
`VC_LLM_RUNNER_CLAUDE_URL` / `VC_LLM_RUNNER_CODEX_URL` and
`VC_LLM_RUNNER_TOKEN`, overriding direct runner settings. No local runner is
needed. Startup doctor requests `GET <base>/v1/models` with Bearer authorization,
a ten-second timeout and no redirects before starting services; 401 explains
token replacement, 402 explains replenishing the token user's production balance.
An invalid or empty catalog also stops startup. The catalog does not reserve
funds: a later run can still fail with 402.

For optional [Web tools](llm.md#web-tools-in-chat-turns), set
`VC_WEB_URL` and `VC_WEB_TURN_SECRET` on the provider Core and deploy a
runner supporting `webMcpUrl` and `nativeWebSearch`. Set `SISLEXA_WEB=true`
in the minimal project's .env or environment to opt in. Both dev and Docker
propagate the saved `PUBLIC_MODEL_API_WEB` setting as `VC_MODEL_API_WEB`.
The signing secret stays on the provider.

This mode sets `VC_CHAT_MODEL_API=true`, `VC_CHAT_TEXT_ONLY=true` and
`VC_CHAT_REQUIRE_BILLING=false`. Core suppresses workspace MCP (Make, KB,
Kanban and other tools), even for saved workspace conversations, and skips its
local Billing accounting wrapper. Production Core alone admits and settles the
run using the token owner's balance and token sid. The two-Core WebSocket test in
`routes/modelRunner.test.ts` verifies a reply and upstream token usage even when
the stand has a local Billing transport configured. It uses a fake runner and
does not constitute a live production smoke test.

Startup/status print an explicit tools-disabled and billing warning. Core UI's
dev server receives only `SISLEXA_STAND_MODEL_API=1` for its warning banner;
the banner contains no API URL or token. Both the Core and Core UI changes must
be present in their dev checkouts. Direct runner URLs/token remain supported
without this mode. Without either kind of endpoint, startup/status report
“модели не настроены”; other services can still run.
Existing `dev:stand` shared mode, source overrides and foreground `run`
retain their existing behavior. `.stand/` is excluded from Git, test selection,
TypeScript, Core's watcher and KB traversal.

## Production file storage (sislex/storage)

`deploy/compose.storage.yml` is an optional production overlay: the published `ghcr.io/sislex/storage`
service (legacy auth, metadata in its own database `storage` of the shared Postgres) and one blob node
(`file-storage-node` target, volume `vc-storage-blobs`, hard capacity `VC_STORAGE_CAPACITY_BYTES`,
default 3 GiB, so file data cannot consume the release headroom of the host). Core runs in
`VC_FILE_STORAGE_MODE=remote` and gets `storage=<https://host:8799>` in `VC_APPLICATIONS`; the browser
opens the service on Caddy port 8799 and the blob node is reachable on 8795 (`tls internal`, same local CA as the stand ports; the node answers 401 without its bearer token), so Core installations on other hosts such as the dev stands can use this storage with `VC_FILE_STORAGE_NODES` pointing at `https://host:8795` (node id `node-1`) and the node and core-service tokens of `/etc/voicechat/storage/`. The overlay is
inert until provisioned: its secrets and paths use `${VAR:?}`.

### Production storage runs on m6 (2026-12-09)

Owner decision: the file storage of production runs on the `m6` Mac, like the speech runners. On m6
(natively, no Docker): clone `~/.sislexa/dev/storage` (since the update of 2026-12-09 at `dev` commit
`b29bfc0`: previews of PDF, office documents and video, content deduplication, instant uploads),
`~/.sislexa/share/storage/run-storage.sh service|node|core-forward`, launchd services
`com.sislexa.storage-service` (127.0.0.1:28799), `com.sislexa.storage-node` (127.0.0.1:28795, blobs in
`~/.sislexa/share/storage/blobs`, capacity 50 GB) and `com.sislexa.storage-core-forward`; settings in
`~/.sislexa/config/storage.env`, tokens and the Caddy root certificate in `~/.sislexa/config/storage/`.
Metadata is SQLite (`~/.sislexa/share/storage/db/storage.sqlite`); the Postgres and SQLite schemas
have the same columns, so the move copied each table as JSON (`import.mjs` beside the launcher).

Network: production reaches m6 over Tailscale (`100.109.148.61`). tailscaled on m6 runs in userspace
mode, so a process there cannot open tailnet addresses; `core-forward` listens on `127.0.0.1:28787`
and carries each connection to Core's own port on the production host with `tailscale nc`
(`STORAGE_CORE_URL` — the public origin refuses `/internal/*`). Identity is reached at the public
`:8443` origin with the Caddy root certificate.

On production `/etc/voicechat/storage-external.yml` (last in `COMPOSE_FILE`) points Core
(`VC_FILE_STORAGE_URL`, `VC_FILE_STORAGE_NODES`) and Caddy (`VC_CADDY_STORAGE_UPSTREAM`,
`VC_CADDY_STORAGE_NODE_UPSTREAM`) at m6; the browser origin `:8799` is unchanged. The local `storage`
and `storage-node` containers were stopped with their data intact (database `storage`, volume
`vc-storage-blobs`, state of 2026-12-09). The same file puts both services behind the profile
`storage-local`, which is never enabled: a deploy pins every service of the effective Compose config
to the image of its running container (`local_image_pins.py`), so a stopped service that is still in
the config fails the deploy at `building` with `No running container for storage` (release 0.1.646,
first attempt); behind the profile a deploy neither requires nor starts them.
Recreating `voicechat` and `caddy` by hand needs `VC_RELEASE_VERSION` and `VC_RELEASE_COMMIT` of the
running release in the environment (`docker compose up -d --no-build --no-deps voicechat caddy`):
the deployment supplies them and `production.env` does not. Rollback: restore
`production.env.bak-storage-m6-20261209`, start both containers and recreate `voicechat` and `caddy`;
files written after the move exist only on m6, and a rollback also has to remove the two `profiles`
entries. Known gap: storage is unavailable while m6 is off.

Preview converters on m6 come from Homebrew (`imagemagick`, `poppler`, `ffmpeg`, cask `libreoffice`);
launchd does not have `/opt/homebrew/bin` in `PATH`, so `storage.env` names them
(`STORAGE_IMAGEMAGICK_PATH`, `STORAGE_PDFTOPPM_PATH`, `STORAGE_FFMPEG_PATH`, `STORAGE_SOFFICE_PATH`).
Updating the m6 storage: boot out `com.sislexa.storage-service`, back up the SQLite file
(`sqlite3 .backup`) and `blobs` into `~/.sislexa/share/storage/backup-<time>-…`, check out the new
commit, `npm ci`, `npm run build`, run one-time migrations with the node up
(`run-storage.sh dedupe` on 2026-12-09: 20 files hashed, 2 merged), bootstrap the service again.

The default Storage image is `ghcr.io/sislex/storage:<commit>-amd64` (0.1.3, `8816adf`), cross-built
with `docker buildx build --platform linux/amd64 -f apps/service/Dockerfile --push` from a clean
checkout of sislex/storage. A deployment writes the running Storage image into its release override,
so a manual switch survives the next Core release, while `VC_STORAGE_IMAGE` only applies when no
override names Storage.

An amd64 host without a suitable registry image can build Storage with
`scripts/prod/storage-image-build.sh` (clones sislex/storage with `VC_GITHUB_TOKEN`, builds the pinned commit,
prints `sislexa-storage:<sha12>`) and passes it to `storage-provision.sh --storage-image`. The overlay has no
`depends_on` on Postgres: that service sits behind a profile, and an undefined dependency invalidates the
whole chain.

`scripts/prod/storage-provision.sh [--dry-run]` (root, idempotent, restart-free) creates the private
directory with the node, core-service and app tokens (uid 1000), the database, an environment block between
`# >>> storage` markers in `/etc/voicechat/production.env` (variable `VC_APPLICATIONS_WITH_STORAGE`, never
`VC_APPLICATIONS`, because `compose_env.py` validates the latter and does not know `storage`) and appends the
overlay to `COMPOSE_FILE`. It prints the final command: build `storage-node`, then
`docker compose up -d storage storage-node voicechat caddy`. Release deploys rewrite the checkout prefix of
`COMPOSE_FILE`, so the overlay follows each new checkout. The storage service reads Core's Identity token from
Core's `outgoing` directory; the daily rotation restarts it together with Core.

## File storage node example

To enable direct transfer, add optional `publicUrl` and `directSecretFile` to
each applicable `VC_FILE_STORAGE_NODES` entry. Nodes without publicUrl retain
Core proxy transfer. The public URL must be reachable by browsers through a TLS
proxy, routing `/v1/direct/*` to that node. On the node set
`VC_FILE_STORAGE_DIRECT_SECRET_FILE` to the same per-node HMAC secret file
(minimum 32 characters; use an independently generated random secret), and
`VC_FILE_STORAGE_UI_ORIGINS` to a JSON array of exact Core UI origins, for example
`["https://core.example"]`. Wildcards and credentialed CORS are not supported.
Preflight permits GET/PUT with Content-Type and Range, exposing range/length
response headers. Signing secrets are loaded at process startup; coordinate
Core/node restarts on rotation, which invalidates outstanding URLs.
Bearer authorization remains required for ordinary node APIs.
Configure TLS, public reachability and origin/secret files during operator
commissioning; this code change does not provision them. Allow up to five
minutes for issued read URLs to expire after revoking a share.

Core accepts `VC_FILE_STORAGE_PART_SIZE_BYTES` (default 8 MiB; integer
1..64 MiB). Existing sessions keep their original part size.
Allow a 24-hour upload window and retain the node's `.uploads/` directory
across restarts. Placement reserves twice the declared size on a single node
for parts plus atomic assembly; after completion only the final blob remains
charged. Core quota reserves the declared size once. Node health includes
active capacity reservations, so free space can be lower than published data
usage. Multipart endpoints use the same node bearer scope as blob operations.
Storage transfer compression introduces no environment variable. Proxies must
preserve `Accept-Encoding`, `Content-Encoding` and `Vary` and must not
recompress Range responses.

`VC_FILE_STORAGE_MAX_FILE_BYTES` configures Core and blob-node single-file limits
(default 1073741824 bytes, 1 GiB; positive safe integer). Set it consistently on
both services. Owner quota is independent and still defaults to 100 MiB.
The HTTP node client shares an undici Agent with keep-alive and HTTP/2 negotiation
for HTTPS nodes (HTTP/1.1 fallback); request deadlines remain 60 seconds.

The Docker target `file-storage-node` starts
`packages/file-storage/src/node/main.ts` on port 8795 with `/data/blobs` as
its default blob directory. `deploy/compose.file-storage.example.yml` defines
two nodes with decimal capacities of 10 GB and 60 GB, separate `/data` volumes,
and separate token files under `deploy/secrets/`. Host ports 8795 and 8796 bind
to loopback. Create the private token files before starting this example.

Configure each node with `VC_FILE_STORAGE_NODE_ID`, `VC_FILE_STORAGE_DIR`,
`VC_FILE_STORAGE_CAPACITY_BYTES` and `VC_FILE_STORAGE_TOKEN_FILE`. Managed mode
uses `SISLEXA_COMPONENT_CONFIG` and component-runtime instead of the static token.
The example does not add nodes to production. Enable the Core coordinator with
`VC_FILE_STORAGE_MODE=embedded` (default `off`) and configure
`VC_FILE_STORAGE_NODES='[{"id":"node-a","url":"http://node-a:8795","tokenFile":"/run/secrets/storage-a"}]'`.
IDs must be unique; HTTP(S) URLs cannot contain credentials, query or fragment.
Mount the token files into Core as well as the corresponding nodes. Core loads
tokens at startup. `VC_FILE_STORAGE_DEFAULT_QUOTA_BYTES` is a nonnegative safe
integer, defaults to 104857600 bytes, and is overridden by Identity's explicit
per-user quota when available. Node health is polled every 15 seconds; two
failed polls remove a node's capacity from the online pool.
Thumbnail generation needs no new environment variable or volume. Core uses its
existing Sharp dependency with a fixed concurrency bound; derived preview bytes
consume node capacity but are excluded from user quota accounting and are
removed with their source file.

Core metadata lives in its existing SQLite/Postgres database and migrates
additively on startup. Back up both metadata and node volumes. Selecting
Chat uploads go to the service by default (`chatFilesBackend=storage`); an
account that stores `machine` keeps them on its machine. Identity sessions and plans without
machine capability use Storage when enabled.

Core defaults to `VC_CHAT_STORAGE_MIGRATION=apply`. Set it to `report` before
startup to inspect legacy spaces without moving files. Reports go to stdout
and include share IDs for spaces retained with their existing grants. Errors
go to stderr. Remote OAuth deployments start migration on the owner's first
authenticated request because token exchange needs request context.
See [Core storage](server-internals.md#core-file-storage) for restart behavior.
Raw/multipart chat uploads require no new environment variables or schema
migration. Core adds `@fastify/multipart` for its scoped upload parser and uses
the existing storage node URL/token configuration for streaming HTTP writes.
The legacy JSON form remains available to already deployed clients.

Shared Make with `VC_MAKE_FILE_STORAGE=service` also needs the paired service
credentials used by Core's application ticket configuration. Core enables
Make delegation for a local deployment when both directions are configured,
and converts authenticated browser proxy requests to short-lived user grants.
Deploy compatible Core and Make versions together: service credentials identify
the application, while the delegation supplies the user for Core storage ACLs.
See [Make authorization](data-auth.md#make-service-storage-authorization).

SM-47 also requires paired Core and Make versions for sessionless owner MCP
calls. Make retains the service bearer and supplies short-lived signed authority;
Core accepts legacy/managed `coreId: legacy` tokens with `VC_MCP_SECRET`, or the
shared application's configured MCP secret and Core ID. No new environment
variable is required. See [MCP Storage admission](data-auth.md#shared-service-rpc-and-mcp-deployment-profiles-b17).

Admin quota writes require an FS-3-capable Identity exposing
`setUserStorageQuota`; the pinned Identity 1.5.2 lacks that method and Core
returns 503 instead of claiming success. The standalone admin process creates
its storage runtime when configured with embedded file storage and closes it
on shutdown. See [quota management](data-auth.md#file-storage-metadata-and-quotas).

## Public chat deployment isolation

The limited `sislexa.by` installation is a separate deployment of **sislexa**.
It does not change the product's default application catalog, model access,
execution modes or voice policy. The owner's 2026-10-20 instruction preserves
`http://89.125.68.35/` on its existing full-feature version: no deployment,
restart, configuration change or data migration there is part of this launch.
Domain DNS, real mail and the public Codex service account remain commissioning
work; a passing local candidate is not an already provisioned public target.

The read-only baseline on 2026-10-20 is Core `0.1.480`, commit
`9c44cb0d211cf23b42de0dcb2735c06ffae8507d`, image `voicechat-server` at
`sha256:bdef5fdf0080423e188bb9794968196cfdb7ea47b5f271ab4660f1fe1dc20913`.
HTTP port 80 returns a Caddy 301 to HTTPS; the direct port 8787 health endpoint
returns 200. A local client's missing TLS issuer is not evidence of an app outage.
Authenticated `/api/system/applications` reports `coreId=localhost` and all seven
local apps enabled. Docker inspection confirms Make, Projects, readers, Image
Studio, Identity, Billing, Analytics and both voice services remain running.

| Boundary | Existing full installation (preserve) | Local public-chat candidate | New public installation (required, not yet provisioned) |
| --- | --- | --- | --- |
| Address / Compose project | `89.125.68.35`, `voiceaichat` | M2 `127.0.0.1:23001`, `sx-dev-m2-07fb81fd` | `https://sislexa.by`, distinct target and project |
| Core / component identity | `localhost` / `production` | `stand-dev-m2-public-chat` for both | Distinct `VC_CORE_ID` and component `environmentId` |
| Core data | `voicechat-server-data` volume | Stand `dev-864e75ef-dd2/voicechat-data` bind | Dedicated data root/volume and outbox |
| PostgreSQL / Billing | `voiceaichat_vc-postgres` / `voiceaichat_vc-billing-data` | Stand PostgreSQL / operator `public-chat-v1/billing-data` | Separate database, ledger and backup set |
| Component state | `/etc/voicechat/components-s3-0.1.334` | Operator `public-chat-v1/components` | New registries, directional grants and session secrets |
| Listening ports | Existing Caddy 80/443 and Core 8787 | Gateway 23001, Core 17801, loopback only | Own bindings; do not replace/reload the old Caddy |

A new Compose project name alone does **not** isolate Core data: root Compose
fixes `volumes.vc-data.name` to `voicechat-server-data`. The new installation must
explicitly override that name or bind a dedicated Core data directory. Inspect
the fully resolved Compose mount sources, database destination, component roots,
runner profiles and port bindings before any start. Never copy provider registries,
stand empty-password policy or the M2 personal Codex login into the public site.
Internal service names such as `/run/sislexa/provider` can match inside containers;
their host mount sources and issuance environments must be separate.

The explicit public configuration is `VC_APPLICATIONS=chat,identity`,
`VC_CHAT_MODELS=codex:gpt-5.6-luna,codex:gpt-5.6-terra,codex:gpt-5.6-sol`,
`VC_CHAT_TEXT_ONLY=true`, `VC_CHAT_REQUIRE_BILLING=true`, `VC_VOICE=off`, and the
separate Billing ledger's `5000000` / `Europe/Minsk` daily policy. Unset model
policy, false text-only/required-Billing flags and default voice-on behavior
remain available to other deployments. Do not put these public restrictions in
shared defaults or change the existing production ledger's persisted policy.

Publication and deployment are separate. The existing Release Center project
`e3dea006-b6f7-45ea-8fa3-97502501456d` targets the old production agent
`02729d2e-be0f-4621-ac2b-8fd1ff39ff93` and `/usr/local/bin/voicechat-deploy`.
Do not use that target for this launch, edit its production settings, or invoke
the installed deploy wrapper. `release-train run` without `--deploy` still merges
PRs and submits release-branch preparation to that Release Center;
`run --resume` preserves a journal's original deploy intent and target.
Consequently neither command is a publication-only shortcut here. Use reviewed
owner/Core PRs and clean immutable artifact publication, then stop before any
release-environment operation until a distinct public target is configured.
See the [reviewed publication sequence](../plans/public-chat-v1.md#reviewed-publication-sequence).

## Deployment application profiles

### Application manifest release metadata

`GET /api/system/applications` adds optional top-level `version`, `commit` and
`releasedAt` strings to existing application rows. The Core UI version dialog
can consume these fields without a UI change. Unknown values are omitted; no
release date is inferred from file timestamps.

`apps/server/src/deploymentApplications.ts` loads pins once when registering the
route, relative to the deployed Core source tree (not the process cwd).
Its explicit owner table maps projects to the kanban tool, voice to stt-runner,
chat to the chat tool / `@voicechat/chat-app`, and storage to the storage tool /
`@sislexa/file-storage`; make, image-studio, web-reader, playwright-reader,
identity, billing and analytics use their matching tool IDs and owner packages.
The table does not add application IDs to the deployment selector.

Sources are tried in order: `deploy/tools.lock.json` tools,
`vendor/owner-artifacts.json` packages, then
`deploy/s3-provider-artifacts.json` providers. The first entry with nonempty
release strings supplies the whole release; fields from different releases are
never combined. Missing, unreadable or malformed files and absent entries do
not fail the endpoint. Storage currently has no owner pin in these manifests,
so its metadata remains absent. Only the three public release fields are copied,
never artifact URLs, internal addresses or credentials. Existing enabled,
location and ticket-entry fields remain unchanged.


`VC_APPLICATIONS=chat` selects a chat-only Core. A public chat with account settings and
quota display uses `VC_APPLICATIONS=chat,identity`; Identity provides the
personal account UI while other product applications remain disabled. Candidate dependency audits are
recorded in `docs/plans/public-chat-v1.md`; run the audit against final owner
pins and distinguish installed packages from reachable runtime services. Other examples are
`chat,make`, `chat,make=https://make.example.org`, and
`chat,web-reader,projects`. Standalone Storage is selected with
`storage=https://storage.example.org` and authenticates ticket redemption with the
per-application `VC_APPLICATION_STORAGE_TOKEN`, following the same secret placement
rules as other external applications. `VC_CORE_ID` identifies the issuing Core in application
tickets. External URLs must be HTTPS without credentials, query or fragment; plain HTTP is accepted only for loopback hosts (`127.0.0.1`, `localhost`, `[::1]`) on local stands.
No selector preserves legacy Core modes.

`VC_APPLICATION_FRONTENDS` uses frontend catalog IDs (for example `make-ui`),
while `VC_APPLICATIONS` uses owner IDs (`make`). Core validates the frontend map
before retaining overrides for enabled local owners through catalog runtime
dependencies. Disabled and external owners do not activate those overrides.
With `NODE_ENV=production`, pinned owner frontend archives take priority even
for local owners. Set `VC_APPLICATION_FRONTENDS_OVERRIDE=1` to opt in to their
configured sources; development and frontends without a pinned owner package
retain overrides. Missing or invalid pinned artifacts do not silently fall back
to containers. Startup logs report the selected source and manifest version/commit.
Unselected sources retain the installed artifact fallback. See
[product panel artifacts](ui.md#независимые-артефакты-продуктовых-панелей).

The local public dev launcher (`scripts/public-build.mjs`) reads
`PUBLIC_CHAT_MODELS` from its state directory's `.env` and passes it to Core as
`VC_CHAT_MODELS` when spawning the service. Changes to that local list require
restarting the dev services; editing the UI catalog alone does not grant model
access. `gpt-6-astra` is already present in the shared Codex catalog and can be
included as `codex:gpt-6-astra` in the deployment list. User deny-list entries
still apply independently.

`VC_CHAT_MODELS` optionally narrows the chat catalog to comma-separated
`provider:model-id` entries from the shared model catalog. For the first public
chat deployment, use
`codex:gpt-5.6-luna,codex:gpt-5.6-terra,codex:gpt-5.6-sol`.
The first permitted entry is the fallback for stale saved model IDs. Core applies
this restriction both to personal model access responses and to execution; user
revocations still take precedence. Missing/empty configuration preserves legacy
behavior; malformed nonempty configuration prevents startup. Compose forwards
this value independently of the application selector. Actual model availability
must also be verified against the configured runner account.

With `VC_CHAT_MODELS`, both GET and PUT responses from `/api/settings` project
the effective account provider and its selected model using the deployment order
and current user restrictions. The projection does not overwrite stored model
preferences on read or when an unrelated preference is patched. Other settings,
including the inactive provider's model and explicit `llmEngineId`, are retained;
the turn manager resolves engine transport separately by provider and role. If
no model is available, clients must use the access response to disable selection
rather than treating the retained preference as executable.

Conversation overrides remain independent. For example, an allowed account Sol
and a forbidden conversation Astra resolve that conversation to the policy's
first permitted model (Luna), not the account's Sol. The existing conversation
`context-snapshot` summary exposes the effective provider/model; account settings
alone are not an authoritative fallback for a forbidden conversation override.

Under an explicit model policy, a turn using inherited account defaults does
not prepend a substitution warning for those projected defaults. Explicit
conversation/project provider or model substitutions still warn, as does an
unavailable engine transport. Without `VC_CHAT_MODELS`, legacy warnings remain
unchanged; `VC_CHAT_TEXT_ONLY` alone does not suppress them. Selection, access
enforcement, execution metadata and stored preferences are unaffected.

The capabilities endpoint reports `analytics.configured` from the managed
Analytics dependency, independently of health. Clients hide Analytics UI and
skip activity/report requests only when the value is explicitly false; a
configured service outage must remain visible. An omitted field preserves
older-server behavior. See [the capability contract](protocol.md#analytics-module-configuration).

`VC_CHAT_TEXT_ONLY=true` disables workspace execution. Separate grants can
still enable conversation file tools and Web. Core ignores saved and
request-level machine preferences, skips machine availability checks and
Git preflight, and supplies no remote machine transport. Tool-free requests
carry `textOnly: true` and `executionDisabled: true` with plan permissions, even
for administrators. This prevents a harmless chat from emitting a preliminary
machine error or being blocked by a stale offline target. Only the server's
configured policy enables this behavior; request flags cannot bypass ordinary
machine checks or preflight refusals. Saved machine preferences are not rewritten.
The Core file-output endpoint then reads only the authenticated user's Core output
directories: saved working directories, shared upload roots and runner filesystem
proxies do not grant access. This prevents a user-supplied workdir from becoming
filesystem authority in a public chat deployment. The
runner must explicitly support this mode; an older incompatible runner rejects
execution. Public release acceptance must verify the installed runner, isolated
profiles and empty tool inventory before enabling registration. Set
`VC_CHAT_REQUIRE_BILLING=true` on a metered public installation: Core then refuses
to start without its Billing dependency instead of silently using legacy
unaccounted turns. Once configured, Billing failures already deny admission.

The same trusted text-only policy also disables auxiliary model work that has
no Billing admission: automatic/manual conversation
summaries, project research, image retouch/Image Studio generation, and the
Anthropic-compatible gateway. KB lexical search and stored summary reads remain
available. Explicit runner/backend settings cannot re-enable these features in
public mode. See [the auxiliary boundary](llm.md) and include ambiguous KB input
and a denied daily-budget admission in release regression; a successful main-turn
settlement alone does not prove that no auxiliary call was dispatched.

The Billing Compose layer forwards optional `BILLING_DAILY_USER_MICRO_USD`
and `BILLING_DAILY_USER_TIME_ZONE` without inventing empty defaults. For the
approved public launch set them to `5000000` and `Europe/Minsk`. Billing persists
the policy with its ledger: removing environment variables later does not disable
an established limit. Invalid or conflicting settings prevent startup. The limit
admits an answer while that user's settled daily spend is below $5; that answer
may cross the threshold, after which new requests are denied until the next day.
Do not substitute this admission policy for a hard per-response monetary bound.

`python3 scripts/prod/compose_env.py applications --file .env` prints derived
`COMPOSE_PROFILES` and `VC_*_MODE` assignments. Apply these assignments to the
Compose environment before invoking root Compose, or use
`python3 scripts/prod/compose_env.py run -- up --build -d`. `npm run docker`, the
deployment script and the stand lifecycle apply this automatically in memory.
With no selector, the generator preserves the former
default local services; existing explicit stand module profiles remain selective.
Local applications enable their service profiles; external applications do not.
Local LLM runners are omitted when both provider URLs are supplied. Voice runners
belong to local Chat by default. Set `VC_VOICE=off` to omit both STT and TTS
containers and clear the legacy voice endpoint URLs passed to Core; `VC_VOICE=on`
is the default. This also works without `VC_APPLICATIONS` and removes an inherited
`voice-runner` profile. Invalid values and `VC_VOICE=off` combined with the wildcard
`COMPOSE_PROFILES=*` fail before Compose runs. Caddy remains enabled in root Compose.
For build A, `VC_APPLICATIONS=chat`, `VC_VOICE=off`, `COMPOSE_PROFILES=postgres`
and both external LLM runner URLs select only Core, Postgres and Caddy. Use the
Compose wrapper above so the generated settings reach Compose. Browser runners
belong to local Playwright Reader.
Optional service dependencies use `required: false`.

The selector also derives `VC_CADDY_MAKE_UPSTREAM`,
`VC_CADDY_PLAYWRIGHT_READER_UPSTREAM` and `VC_CADDY_IMAGE_STUDIO_UPSTREAM`.
Local applications retain their direct service upstreams. Disabled and external
applications use `voicechat:8787`, so both public and internal Caddy HTTPS sites
return Core's `404 application_disabled` instead of proxying to absent services.
Without a selector, the original direct Caddy upstream defaults are preserved.

Both public and internal HTTPS sites apply `encode zstd gzip` before all
`handle` branches, including direct Make, Image Studio and Playwright Reader
upstreams. The response MIME allowlist covers JSON (including +json), JavaScript,
Wasm, HTML, plain text, CSS and SVG; SSE is deliberately excluded. Requests
with Range or WebSocket Upgrade and paths ending in `/exec-stream` (or its
children) bypass encode. Core's existing br/gzip responses are not recompressed.
The stand lease port block is unchanged.

Validate with `VC_PUBLIC_HOST=localhost caddy validate --config Caddyfile`.
The live proxy regression test uses the actual public site's configuration,
temporary loopback ports and a mock upstream:
`CADDY_BIN=/path/to/caddy npm run test:files -- apps/server/src/infra.caddyCompression.test.ts`.
It verifies gzip JSON through all four upstream branches, first SSE/exec chunks
before completion, and a WebSocket `/ws` round-trip. It is skipped without
`CADDY_BIN`; Caddy 2.10.2 was used for task validation.

Operator verification on 2026-10-19 used a separate Docker project and disposable
Postgres/data volumes on the M2 host: chat-only with voice off ran exactly Core,
Postgres and Caddy, accepted an administrator login, exposed the chat-only
manifest and returned the expected disabled responses over certificate-verified
HTTPS. This isolated check does not replace the complete four-profile acceptance
or the final production-snapshot release validation below.

Local Projects enables Kanban and Postgres. When Projects is off or external,
the stand no longer requires those profiles or a database URL; SQLite remains
available. Restoring a Postgres snapshot still requires its profile explicitly.
External application credentials continue to use the B01 per-application token
settings; the generator does not create or modify credentials. Root Compose
forwards `VC_APPLICATION_<ID>_TOKEN`, `VC_APPLICATION_<ID>_SERVICE_TOKEN` and
`VC_APPLICATION_<ID>_MCP_SECRET` to Core for each application, using uppercase IDs
with hyphens replaced by underscores. Unset credentials remain empty; they never
fall back to the shared internal token or MCP secret. These values are not
forwarded to local application containers.

Before merge, the operator must validate the four application combinations on
`dev-m2`: inspect the manifest, authenticate, check disabled prefixes and runner
MCP inventories, redeem an external Make ticket, and inspect Compose services.
This commissioning is separate from repository tests and has not been performed
by C01's sandbox worker (deployment is prohibited in that task).


# Деплой: Docker, HTTPS, прод-сервер, env

## Turn diagnostic limits

Core reads positive integer Lab concurrency limits from `VC_LAB_CLAUDE_PARALLEL`,
`VC_LAB_CODEX_PARALLEL`, `VC_LAB_GEMMA_PARALLEL` and `VC_LAB_MACHINE_PARALLEL`.

Core reads `VC_STAGE_SNAPSHOT_FIELD_BYTES` (262144),
`VC_STAGE_SNAPSHOT_CONVERSATION_BYTES` (10485760) and
`VC_STAGE_SNAPSHOT_TTL_MS` (604800000). Invalid or nonpositive snapshot limits
use the defaults. Turn defaults are two attempts, 3600000 ms, 500 tool calls
and USD 100, configured by `TURN_MAX_ATTEMPTS`, `TURN_MAX_DURATION_MS`,
`TURN_MAX_TOOL_CALLS` and `TURN_MAX_COST_USD` respectively.

## Make Desktop releases

Core serves authenticated `/api/make-desktop` releases from private
`sislex/make-desktop` using server-only `VC_GITHUB_TOKEN` (release read access).
Metadata is cached for five minutes; installers stream without exposing tokens
or signed upstream URLs. Keep stable `vMAJOR.MINOR.PATCH` tags immutable and retain
old releases for `/download/:platform?version=VERSION` recovery. The owner emits
JSON-compatible YAML feeds and publishes only after all six installers are built.
See [client distribution](clients.md#make-desktop-release-distribution).

## Public model API configuration

Core's `VC_MODEL_API_CONCURRENCY` defaults to 4 concurrent operations per token
(one token usually serves a whole stand: chat turns plus titles and summaries);
`VC_MODEL_API_REQUESTS_PER_MINUTE` defaults to 60 run requests per token.
Both use positive integer configuration. Unsettled model API outbox jobs retain
concurrency slots. The public adapter requires configured Billing and a remote
runner; it does not expose the private runner service directly.
A consuming Core uses `<provider-core>/api/model-runner` as its runner base URL
and a user Bearer token as `VC_LLM_RUNNER_TOKEN`. See
[execution and authorization](llm.md#api-моделей).

## Core process reaping

The `voicechat` Compose service runs with `init: true`. Core is otherwise PID 1 and does not wait for
processes it did not spawn: helpers that git detached during the module knowledge base refresh were adopted
by it and stayed zombies (72 every 10 minutes on production) until the container's process limit (`pids.max`,
about 9400) was exhausted after roughly 43 hours. From then on Core could not spawn anything and
`docker exec` failed with `procReady not received`, while HTTP kept answering. The refresh also runs git with
`gc.auto=0` and `maintenance.auto=false`. Diagnose with `docker stats --no-stream` (PIDs column) and
`ps -eo stat,ppid,comm | grep '^Z'` on the host; a container restart clears the zombies.

## Core memory diagnostics

The Compose `voicechat` service keeps its `mem_limit: 1g` and starts Node with
`--max-old-space-size=768 --heapsnapshot-near-heap-limit=1
--diagnostic-dir=/data/diagnostics`. Startup creates that directory and removes
previous `*.heapsnapshot` files before starting Node, retaining at most one
automatic near-limit snapshot per process run. Retrieve the snapshot from the
Core data volume at `/data/diagnostics` before restarting the container.
Snapshots contain process memory and should be treated as private diagnostics.
Every five minutes, `docker logs` receives a JSON `process_memory` event with
`rss`, `heapUsed`, `heapTotal`, `external`, and `arrayBuffers` in MiB.
The heap cap leaves space for native allocations but does not guarantee that
a snapshot completes before the container memory limit is reached.

## Contract pin release

The npm subprocess helper in `scripts/contracts-release.mjs` sets the global
`--loglevel=error` option before the subcommand and captures stdout and stderr.
An inherited `npm_config_loglevel=silent` would otherwise suppress npm's peer
conflict diagnostics even though stderr is piped. Consumer failure reports retain
both streams. The regression in `contracts-release.test.mjs` deliberately enables
`silent`, builds the conflicting peer from local tarballs with a `file:` peer
reference, and uses an isolated cache in offline mode. It checks the ERESOLVE
chain and successful installation in the subsequent consumer.

`node scripts/contracts-release.mjs <package> --version x.y.z --source <owner-path>
--commit <full-sha> [--consumers name=/assigned/checkout,...]` prepares a local
contract release. See [Shared](shared.md#one-command-contract-release) for owner
and Shared examples. Run from the target Core checkout with explicit, assigned
consumer paths. Temporary clones live under `DELIVERY_ATTEMPT_ROOT/tmp` when
allocated, otherwise under Core's `artifacts/contracts-release`, and are removed
on completion or error. Owner pack lifecycle scripts run in that detached clone.

The command updates dependency and peer pins, vendors the content-addressed
archive, records provenance, and runs `npm install --package-lock-only
--ignore-scripts --strict-peer-deps` in each target. Consumers additionally run
`npm ci --ignore-scripts --strict-peer-deps`; Core's installed dependencies are
not replaced. It never commits, pushes, publishes or deploys.

Use dedicated consumer checkouts: their manifests, lockfiles, vendor metadata
and installed dependencies are modified. Results are JSON lines with `consumer`,
`status`, and npm diagnostics on failure. A peer conflict is an actionable
failure, never bypassed with `--force` or `--legacy-peer-deps`. Other consumers
are still checked. Failed targets retain their proposed pins and archive for
review; this is not an atomic multi-repository transaction. Correct the peer
baseline or choose a compatible release and rerun. Existing unrelated snapshot
entries and metadata are preserved, and old archives are not pruned.

Review the resulting diffs and all consumer results before commissioning the
release through the normal operator workflow. A successful local command does
not constitute production deployment or consumer application acceptance.

Module details: `llm-runner:README.md`

## Release train planning (B01)

`node scripts/release-train.mjs plan [--json]` is a read-only preflight. It reads
every GitHub owner application in `deploy/tools.lock.json`, reports its pinned
version/commit, proposed next patch, and all commit subjects ahead on `dev`.
Shared repositories (for example STT/TTS) remain separate report rows but have
one proposed owner release. Inconsistent shared pins block the plan.

Owner branch heads are resolved through the GitHub REST API before paginated
comparison. The planner checks the published `v<pinned-version>` release against
the actual tag commit, not its potentially moving `target_commitish`. Missing
releases, draft releases and mismatched commits are distinguished in JSON.
When the proposed next patch is already published, the planner resolves its actual
tag commit and compares it with dev. Identical dev or a fast-forward whose complete
file diff stays within `docs/kb/` reuses that release at the tag commit: the journal
skips prepare, gate, push and publication, but still verifies provenance and images
before pinning Core. Renames from outside KB, diverged history, code changes and
GitHub's saturated 300-file comparison block reuse and require a new version.
Core commits come from local `origin/main..origin/dev`; refresh these refs before
planning. The planner never fetches, clones, creates directories, writes Git
state, logs into Docker, publishes, or deploys.

Prerequisites are a reachable Docker daemon (`docker info`), nonempty `GH_TOKEN`
or `GITHUB_TOKEN` (never printed), and an existing `$SISLEXA_HOME/worktrees` root
(default `~/.sislexa/worktrees`; legacy fallback described below).
The root must be a directory and must not be a symlink. Its unrelated development
copies and other entries do not block planning: execution uses private journal
clones and checks the owner checkout before its gate. An empty root is valid. Missing,
unreadable or unsafe roots block planning; the planner never repairs them.
API failures, diverged owner branches, mismatched published tags and missing
Core refs also block readiness. JSON uses schema version 1 and `ready`; blocked
plans still include available results and exit 1. Successful plans exit 0.

The ordered proposal covers owner patch/gate/merge/publish/verification, Core
pin and KB updates, Core gate/merge, then Release Center preflight and branch
creation. An unchanged owner missing its pinned release proposes publication
of that exact pin. Production deployment remains a separate explicit operator
action through `run --deploy`. Fixture Git repositories and fake HTTP responses
test these adapters without contacting real owners.

## Release train execution (C01)

The train makes up to three attempts per Release Center preflight GET and per
branch list GET used to select the version. Transport failures (including
timeouts) and HTTP 408/502/503/504 trigger waits of 1 and 2 seconds. Logs
include the endpoint, attempt, cause and next delay. An explicit `ok: false`
stops the train immediately. If preflight fails, no branch is created.
`run --resume <id>` resumes the pending step with completed publications
intact. The same preflight check runs again before a new branch POST.
The POST itself is outside this retry policy.

The operator launcher derives the journal UUID from the failed job's
`stopped at branch; run --resume` line and records it alongside each retry.
It serializes job creation and permits one child per failed job. The guarded
CLI entry runs `run --resume <uuid>` only for a matching checkout and Release
Center target. Under the journal lock it requires an unchanged failed from-dev
snapshot pending branch, no deployment, completed owner and Core checkpoints,
and matching pin and push SHAs. A retry checks live origin/dev even when the
branch already exists. An existing fast branch with matching SHA completes
the step without another POST.

`node scripts/release-train.mjs run [--apps a,b|core] [--deploy] [--from-dev [--no-tests]]` executes the plan.

A `--from-dev` build also bundles the Identity UI (login page, profile, admin user card) from the
Identity working copy: the Core UI build temporarily replaces its pinned `@sislexa/identity`
package with an `npm pack` of the dev checkout and restores the pinned copies afterwards.

Selected owner repositories release concurrently in separate checkouts; applications
sharing a repository use one owner release. Commands run asynchronously, with isolated
verification deadlines and Docker credentials. Desktop remains frozen and excluded.
Before preparing a version bump and before each owner gate (including after rebase),
the train runs the owner's `kb:check`. Stale-topic diagnostic lines from the KB CLI
select existing topics for `touch`; the train records full checked SHAs, regenerates
the index when supported, checks KB again and creates a separate `docs(kb): reconcile`
commit. Other checker failures still block release. The journal records the reconciled
HEAD so publication uses the exact gated commit; repeated gates do not add duplicate commits.
The journal checkpoints each owner's steps independently. On failure, no new owner
step starts, in-flight operations finish and save their results, and Core pinning is
blocked. Resume skips completed steps and reconciles interrupted steps, including
checkpoints from older sequential journals. Once every owner is verified, the train
writes all pins in one Core commit, checks Core once and promotes once (a concurrent
Core dev push can still require a rebase and another check).

Make, Web Reader, Playwright Reader and Image Studio release their main
`@sislexa/<app>` and `@voicechat/<app>-contracts` packages together. Make uses
`set-version`. For owners without that script the train bumps the contracts
workspace and exact references in the root and sibling workspaces. Playwright
Reader's separate `@voicechat/browser-contracts` has its own version. Kanban has
no npm pair in Core.

The owner's `pack:release` packs both archives from one clean commit. Verification
requires both assets in that commit's release manifest at the release version.
The train downloads them together and runs `release-composition.mjs apply` once
for all selected pairs. Before the Core gate, `npm run vendor:publish` skips
already published content-addressed asset names. Archives stay out of Git.
One pin commit updates the root, server and shared package manifests,
`package-lock.json`, `vendor/owner-artifacts.json` and applicable entries in
`dependency-snapshots.json` alongside the tool and image pins. Before requesting
a Core release branch, even with `--no-tests`, the train checks Make and each
released pair for matching versions and commits and checks the lockfile against
the artifact inventory. Unselected readers and Image Studio keep their existing pins.

`plan --from-dev [--json]` previews the fast path. `run --from-dev` bumps
changed owners from their planned dev commit and runs `gate:quick -- --base <pinned commit>`,
falling back to `affected-check`, then `gate` only when the preceding scripts
are absent. It pushes the gated commit to dev without force and publishes and
verifies that exact commit. On a concurrent dev push, it fetches, rebases only
the train's version/KB commits, invalidates the old gate and gates again before
retrying. A failed rebase gate remains required on resume.

Core pins on dev, runs `gate:quick -- --base origin/main`, and pushes dev
without force (including rebase and recheck on a concurrent push). No owner
release PR or Core dev → main PR is created. After preflight the train checks
that origin/dev still equals the pin commit and requests
`POST /releases/branches {branch, baseBranch: 'dev', fast: true}`.
The Release Center must support fast releases and have fastReleaseTestCommand
configured; rejection (including fast_release_disabled), or a response without
`fast: true`, stops the train without falling back to the full path.
If the fast branch POST loses its response (transport failure, HTTP 408 or 5xx),
the train reads the branch list again without repeating the POST. It accepts
only the exact planned branch with the journal pin SHA and `fast: true`.
Missing or conflicting results stop the train before deployment. Resume the
same journal to recheck the branch without publishing packages again. Only
if the branch is still absent can resume create it after preflight and the
origin/dev check. An explicit `fast_release_disabled` rejection reports the
Release Center configuration hint.
Publication, verification, preflight, and optional deploy/health remain in place.
The journal preserves from-dev mode on `run --resume <id>`; do not repeat mode,
selection or deploy flags when resuming. The planner text and CLI parsing live in
`scripts/release-train.mjs`; journal step selection, gate fallback, dev-push
reconciliation and the Release Center request live in `scripts/release-train-run.mjs`.

**Dev release without tests (owner decision 2026-12-06).** `run --from-dev --no-tests` skips every
owner gate and the Core gate; bumps, pushes, publication, verification, preflight and the fast
release branch stay. `--no-tests` is rejected without `--from-dev` and is kept in the journal for
resume. `--apps core` releases Core alone with its current pins (no owner is selected; it cannot be
combined with owner apps). For the Sislexa project the Release Center `fastReleaseTestCommand` is a
minimal gate `npm run gate:dev-release` (owner decision 2026-12-06: production gets only dev
releases with a minimal test set): workspace typecheck, the Core UI artifact check (`build`) and the
server smoke test `apps/server/src/server.test.ts` — about 15 s locally plus dependency install,
instead of 8–10 min of `gate:quick`. Deploy (image build, switch, health check with rollback) stays.
The full gate on fresh main remains where broader test failures surface.
Fastest Core-only path: `node scripts/release-train.mjs run --apps core --from-dev --no-tests`,
then `POST /api/projects/<id>/releases/deploy {branch}`.

Without `--from-dev`, the full-gate/main path described below is unchanged.
After a fast release, main catches up through a normal dev → main PR only
on the owner's instruction; the train does not perform that promotion.
For `--apps core`, `createJournal` stops before publication and lists every failed
prerequisite by name plus `missing core` if Core data is absent. The error omits
check details and application errors. To verify Core-only readiness without starting
a release, call `planReleaseTrain` from `scripts/release-train.mjs`, then pass the
returned plan to `createJournal` from `scripts/release-train-run.mjs` with
`apps: ['core']`; do not pass the resulting journal to `executeJournal`. The
journal must contain Core data and an empty `owners` array. Failed application rows
for unrelated owners are ignored, while failed environment prerequisites still
block this dry check.

With `--apps`, only the environment prerequisites, Core refs and the selected owners must be ready; blockers of owners that are not released (for example a stale pin) are reported by `plan` but do not stop the train. Without `--apps` the whole plan must be ready. Application names are tools-lock keys. Selecting one alias selects its entire
owner repository (including both voice services). An unchanged owner with a
missing release publishes the exact existing pin without a version bump.

The version bump writes the root and application manifests and refreshes the lock.
Prepare reconciles KB topics only when it actually created a bump commit; an
already matching version does not create a standalone KB reconciliation commit.
An owner whose root `package.json` defines a `set-version` script (Make keeps
`apps/make`, `packages/make-app` and `packages/make-contracts` in lockstep) bumps
itself instead: the runner installs dependencies and runs
`npm run set-version -- <version>`, then commits every manifest it changed.

The runner creates private partial clones (`--filter=blob:none`: history and trees, file contents on checkout) below
`$SISLEXA_HOME/state/release-train/<id>/` and an atomic, mode-0600 journal at
`$SISLEXA_HOME/state/release-train/<id>.json`.
`SISLEXA_HOME` defaults to `~/.sislexa`; the common layout is `worktrees/`,
`state/release-train/`, `env/` and `config/`. The planner and runner share
`sislexaPaths` in `scripts/release-train.mjs`. Resolving paths creates no
directories; the planner still requires an existing safe worktree root and rejects
symlinks. Operators can create `~/.sislexa/worktrees` (or its configured equivalent)
before planning. The train creates journal storage when executing; env/config are
reserved locations, not directories the read-only planner creates.

Each missing new directory falls back independently to the existing
`~/sislexa-worktrees` or `~/.local/state/sislexa/release-train`, including when
`SISLEXA_HOME` is configured. A single stderr warning lists the legacy paths used.
Existing new locations take precedence; no directories are moved automatically.
Resume looks for the requested `<id>.json` in the new location first, then the old
location even if the new directory already exists. It keeps the old workspace,
journal and lock together when resuming there. Move legacy storage only while no
train is running; other agent and development checkout locations are unchanged. `run --resume <id>` retains the
original owner selection, versions and deploy intent; it skips completed
steps. For a retried incomplete owner prepare in from-dev mode, the runner fetches
origin/dev and accepts only a fast-forward from the saved owner source. It resets
partial version/KB edits in its private clone (including ignored output, preserving
node_modules), checks out the source, records the new source and its
from/to history in the journal, and prints `owner X: source advanced A → B`.
Rewritten dev history requires a new plan. Completed prepare and published
owners keep their recorded commits. The read-only planner also reports a missing
`node_modules/.bin/tsx` as a blocked dependencies prerequisite. Do not edit journals or run the same journal concurrently. A `.json.lock`
file excludes competing runners; after a hard process/host crash, confirm the
runner is no longer active before removing its stale lock and resuming.
The train CLI and the launcher's storage build share an exclusive
`~/.sislexa/state/release-docker.lock` directory across journal IDs. The train passes a lock-local push log to every parallel owner publisher; each
successful image push records its repository immediately, before the GitHub
release is published. After all parallel owners settle, even when a later push or
publication fails, `cleanupDocker` in `scripts/release-train-docker.mjs` checks
the endpoint from `docker context inspect`. If inspection fails or the endpoint
does not start with `unix://` (including SSH and TCP), cleanup stops.

On local Unix sockets, `oldImageTags` selects older tags only for recorded
`ghcr.io/sislex/<name>` repositories. It preserves all tags of the two newest
distinct image IDs per repository and of images used by running containers.
Tags are removed without force. Cleanup ends here on Docker Desktop, the standard
Linux socket and other Colima profiles, leaving stopped containers and build cache intact.

Only a Unix endpoint ending exactly in `/.colima/default/docker.sock` permits
global pruning. Each prune command passes the inspected endpoint via `--host`
so a context switch cannot redirect it. The helper prunes the builder cache
(`--keep-storage 10GB`), stopped containers and dangling images, then runs
`colima ssh -- sudo fstrim -a` on macOS. Cleanup errors are logged without
changing the release outcome. The storage launcher uses the Docker helper in
`CORE_CHECKOUT` (default `~/.sislexa/worktrees/core-pub`).

After saving `completed`, `executeJournal` removes the train's workspace
`<id>/` while retaining `<id>.json` for history. Failed trains retain their
workspace for diagnosis and resume. Each successful execution also removes
unlocked failed workspaces whose journal's last-modified time is more than
48 hours old, including legacy journals without timestamp fields. Cleanup
acquires the same exclusive journal lock before checking status and age;
running, locked, malformed and missing journals are not eligible.
Failures identify the journal and failed
step and exit nonzero. The error and journal include the failed command, exit code,
and last 40 output lines, with environment credentials, bearer tokens and recognized
token formats redacted. Successful resume clears the saved error.

Immediately before every Core gate, including a resumed gate after the pin step was
already journaled, the runner fetches current `origin/dev` and rebases the train's
single pin commit onto it. If the only conflict is the generated `docs/kb/README.md`,
`refreshCore` checks out the dev index, runs `npm run kb:index` on the merged tree,
stages only that file and continues the rebase without opening an editor. Any other
conflict or a failed regeneration aborts the rebase before the gate. Resume uses
the recorded pin and skips completed owner publications.

A package manifest or lockfile change in the refreshed
dev history is reported as requiring dependency reinstallation; the gate's `npm ci`
then installs that exact tree. The refresh also removes untracked `vendor/*.tgz`
archives only when the shared reachability analysis finds no manifest, inventory or
script reference. Its log reports the dev SHA, old/new pin SHA, dependency decision
and removed archive paths, so an operator can see exactly what resume refreshed.

The launching Core checkout must already have `node_modules/.bin/tsx`; otherwise
the runner stops before planning or resuming with an installation hint. GitHub API
requests retry HTTP 422, 5xx and network failures up to five times after the initial
attempt, with 1/2/4/8/16-second backoff. Final errors include HTTP status and GitHub
`message`/`errors`. Verification polls the release, provenance manifest and Docker
manifests every five seconds for up to five minutes; request and Docker timeouts
are bounded by the remaining verification time.

If the Core pin push is rejected because `dev` advanced, the runner fetches and
rebases the pin commit onto `origin/dev`, reruns the Core gate, and pushes without
force. This push retry also supports conflicts confined to the frontmatter of
top-level KB topics. It keeps dev metadata and the merged body, touches the
affected topics and rebuilds the index. Other conflicts abort the rebase.
The journal records the rebased pin and invalidates the earlier Core gate so a
failed gate must pass on resume before the rebased commit can be pushed.

Owners with a `kb:check` script must have fresh knowledge topics before the version bump (the train stops otherwise); after the bump commit the train touches only topics whose `areas` cover the bumped manifests, records the full 40-character reviewed commit for owners that require unambiguous metadata, re-indexes, commits that reconciliation separately (an amend would orphan the recorded commit) and runs `kb:check` again. Changed owners update the root and every selected application `package.json`,
then run `npm install --package-lock-only` (never `npm version --workspaces`).
The runner installs dependencies in its clones and runs `gate:release` when the
owner provides it, otherwise `gate`. It pushes `release/<version>`, creates a PR
to `main`, and requests a merge constrained to the gated head SHA. Required
reviews and GitHub protections still apply: merge rejection stops the train;
resume after review/check completion. `dev` advances without force to merged
`main`; concurrent incompatible changes stop execution.

Publication uses a new clean clone and the existing
`scripts/owner-release-publish.mjs --source` adapter. GHCR login sends the GitHub
token on stdin into a temporary `DOCKER_CONFIG`; the directory is removed on
success and failure. Before login, the temporary config links existing `cli-plugins`
and `contexts` directories from the original `DOCKER_CONFIG` (or `~/.docker`
when unset), and copies only a nonempty `currentContext` from `config.json`.
This preserves user-installed buildx and the selected daemon (including Colima).
Registry credentials and helpers (`auths`, `credsStore`, `credHelpers`) are not
copied; GHCR login writes credentials only into the temporary config. Missing
plugins, contexts or config leave the previous empty-config behavior unchanged.
Verification checks the actual GitHub tag commit, release
manifest provenance and all expected remote images before Core pins change.
Retries reconcile existing PRs, release branches and deployments instead of
blindly creating new ones. Core updates tools-lock versions/commits, compose
image tags and the deployment KB, runs KB touch/log/index and `npm run gate`,
then merges a PR from `dev` to `main`.

Operator commissioning must supply `GH_TOKEN` or `GITHUB_TOKEN`, Git push
authentication, Docker, npm and Git, plus `RELEASE_CENTER_URL`,
`RELEASE_CENTER_PROJECT_ID` and `RELEASE_CENTER_TOKEN`. The latter must authorize
the project's release APIs; the runner does not create or change credentials.
`RELEASE_CENTER_AGENT_ID` optionally selects the build machine. Release Center
GET `/releases/preflight` must pass before POST `/releases/branches` with the
next patch branch based on `main`. Core moving after its merge blocks branch
creation. Release Center accepts the project's configured `ciBaseBranch` or an
existing `release/x.y.z` branch as the base. The train explicitly requests `main`,
so a project configured for development on `dev` rejects branch creation with
`Разрешены только ветки release/x.y.z`, even though the destination release name
is valid. This failure happens before preparation is admitted. For this operator
step, record the current project setting, temporarily select `main`, resume the
same journal, and restore the previous setting after branch creation is accepted
(or if creation fails). The accepted preparation retains its resolved target;
restoring the development setting does not change its source. Do not alter the
journal or substitute an ungated development commit. With `--deploy`, the runner first polls the
branch's own preparation record (`preparing` -> `ready`; branch creation itself adds it, so it is never
mistaken for a deployment — until 2026-10-27 it was, and 0.1.495 waited for a deployment that was never
started), then POST `/releases/deploy` starts deployment and the
runner polls release failure status and `${RELEASE_HEALTH_URL}/api/health` for
the new version for up to five minutes. Connection failures and HTTP 502/503
from either endpoint retry with 1/2/4/8-second backoff capped at 10 seconds;
requests and sleeps are bounded by the remaining time. Each retry logs its
reason and the last observed version with secrets redacted. A successful health
response with a different version, or a reported commit different from the release
branch SHA, fails immediately. Failed/cancelled deployments and other HTTP errors
also fail immediately. Timeout diagnostics retain the last observed version
(`unavailable` if no successful health response arrived). Without that flag it stops after branch
creation. Real publication/deployment and token commissioning are operator
actions, separate from fixture verification of the implementation.

## Dev stand gateway and Core component (C02)

### Operator workflow: working copy to preview

`node scripts/dev-stand.mjs start --config <private.json> --journal <new.json>`
attaches an existing working copy through the existing asynchronous live API.
It returns the admitted operation immediately; `--watch` observes it every two
seconds and prints changes plus ten-second progress. No package publication,
Docker build or gate completion is required before showing the preview.

The private, owner-readable configuration contains `coreUrl`, `tokenFile`,
`projectId`, `standId`, `component` and the absolute `workingCopyPath` on the
stand machine. The token stays in its separate private file and is sent only in
the authorization header; redirects are refused. The existing server checks
project/machine authorization, repository origin and working-copy containment.
Dependencies are prepared by the live adapter, not installed by this CLI.

Use `status` with the same configuration/journal to read the operation, stand
health, live state, exact commit and discovered LAN/Tailscale addresses. Run
`npm run gate:task -- --base <sha>` separately in the working copy while reviewing
the preview. The current task ceiling is 1,000 tests / 300 seconds; a preview is
not passing gate evidence. Normal quick/full promotion gates still apply.

`stop` uses a **new** journal and restores the server's saved previous component.
Mutation journals use exclusive creation and mode 0600. A lost response or
interrupted admission is `uncertain`, never automatically retried or reported
as success; reconcile the existing operation before starting a new mutation.
`status` performs GET requests only. A successful operation is reported separately
from current stand health, since a later runtime failure must remain visible.

The CLI and real HTTP fixture tests are in `scripts/dev-stand.mjs` and
`scripts/dev-stand-cli.test.mjs`. Live host acceptance is separate from these tests.

Kanban owns dev-stand allocation, data copies and the schema-1 manifest defined in
`packages/shared/src/devStand.ts`. Core delegates the B01 collection, single-stand
(manifest), delete and component start/reset routes under
`/api/projects/:id/dev-stands` through its existing authenticated Kanban proxy.
Kanban remains responsible for project access checks, request validation and
the lifecycle; Core does not allocate environments or write manifests.

### Make frontend artifacts: preview-build and deploy-configuration

In `scripts/dev-stand-local.mjs`, shared mode with a prepared Make source starts
`make-ui-build` (`npm run dev` in `packages/make-app`) and `make-ui` (the Make
checkout's `scripts/application-frontend-server.mjs`) as separate child processes.
Core routes `make-ui` to that server through `VC_APPLICATION_FRONTENDS`.
Setting an environment variable inside the watcher cannot configure its sibling
server: `sharedServices` explicitly sets `VC_APPLICATION_DEV=1` on `make-ui`.
This change applies to the shared stand with a prepared Make checkout.

On a new build-process launch, `startService` removes the previous
`packages/make-app/dist/manifest.json` and waits for its replacement before
starting the frontend server. It initially derives metadata from repository HEAD,
but for the frontend server it replaces `VC_APPLICATION_COMMIT`,
`VC_APPLICATION_VERSION`, `VC_APPLICATION_API_VERSION` and release metadata with
values from that manifest. The three manifest fields must be nonempty strings;
the generated metadata overrides inherited environment values. The process fixture
in `scripts/dev-stand-local.test.mjs` verifies manifest metadata and the dev flag
received by the server; it substitutes the Make implementation and does not test
Git-triggered rebuilds or mismatch handling.

The Make watcher and its server implementation belong to the Make repository
([ownership map](modules.md), `make:README.md`). This Core checkout has neither
`application-frontend-dev.mjs` nor the owner topics `preview-build` and
`deploy-configuration`. Git HEAD/ref/packed-refs watching, worktree path resolution,
builder commit overrides and Make's dev-mode health/mismatch semantics therefore
require verification in that owner checkout; this Core merge does not establish
them. Core's own `scripts/application-frontend-server.mjs` is a different server:
it has no `VC_APPLICATION_DEV` exception, rejects any version/commit/apiVersion
mismatch and returns startup runtime metadata from `/v1/health`. Do not infer Make
behavior from this same-named Core file.

### Clean stand database fixture

`fixtures/stand/seed.sql` is a plain PostgreSQL dump built from a new empty
database, never a copy of production or `sislexa_dev`. After changing Core
migrations or seed defaults, run
`SISLEXA_STAND_PG=postgres://USER@127.0.0.1:5432 npm run stand:seed:refresh`
with PostgreSQL client tools on PATH and a role allowed to create databases.
The generator connects to the maintenance database `postgres`, creates a
random `stand_seed_*` database from `template0`, initializes `VoiceChatDb`,
provisions users through Identity and removes only that temporary database in
a finally block. The URL's database path is ignored. No existing application
database is migrated. Use a pg_dump client compatible with the server.

The fixture contains `admin/123` (admin) and `user/123` (developer), no 2FA
or mandatory password change, onboarded default settings, the default tariff
including `chat.use`, and one team space named `Stand` owned by admin.
Identity also requires and automatically provisions one personal tenant per
user; these must not be removed to force the total tenant count to one.
All Core-created service tables are included, without conversations, agents,
sessions or access tokens. The deliberately public test password uses fixed
fixture-only scrypt salts. Fixed IDs/times, sorted COPY rows and stripped
pg_dump version/timestamp/restrict headers make repeated refreshes byte-identical
with the same code and PostgreSQL toolchain.

Restore into an empty database with
`psql -X -v ON_ERROR_STOP=1 -d "$STAND_DB_URL" -f fixtures/stand/seed.sql`.
The launcher contract is this path and plain SQL; the launcher is maintained
separately. Validate with
`VC_TEST_DB_URL=postgres://USER@127.0.0.1:5432/postgres node --import tsx --test scripts/stand-seed.test.mjs`.
Database tests create and remove their own temporary databases, check psql
restore and Core reopening, roles, passwords, settings and reproducibility.
Without `VC_TEST_DB_URL`, only the offline fixture checks run.

### Isolated local stand without Docker (`npm run dev:stand`)

`npm run dev:stand` (`scripts/dev-stand-local.mjs`) starts a complete Sislexa copy on
one machine without Docker: Identity, Billing, Analytics, Core, Kanban, Make, Web
Reader (with the web-recorder build), Playwright Reader, browser runner, Image
Studio, TTS, STT, automation runner, the three application frontends and Core UI.
Servers run with `tsx watch`, Core UI with Vite HMR. Only the LLM Runner is
external. `npm run dev:stand:status` lists this stand's processes and ports;
`npm run dev:stand:stop` stops only them and keeps the data. A repeated start
reuses running processes only when their source root and launch configuration match
the hashed record in `run/<service>.source.json`; missing or changed records restart
the service process group. Detaching Make also stops its frontend and watcher,
and changing frontend routing restarts Core. Ports held by other processes are refused.
On native Windows, the launcher resolves Node to `process.execPath` and runs npm/npx
through their JavaScript entry points (using `npm_execpath` or the npm bundled next
to Node). This preserves paths with spaces without invoking cmd.exe. Stopping a
service uses `taskkill /PID <pid> /T /F`; POSIX retains process-group signals.
New private stand directories use the component runtime's owner-only Windows ACL,
and a non-portable runner file is checked with the same ACL validator instead of
POSIX mode bits. A failed detached start also cleans up the stand's processes.

Native Windows commissioning still requires compatible owner dependencies:
older published `@voicechat/shared` and `@sislexa/component-runtime` packages
reject drive-letter paths or lack Windows private-file handling. Local overlays
of the already fixed package sources are temporary commissioning measures;
`npm ci` removes them. Publish and pin compatible packages before treating this
as a clean-install guarantee. Billing and Analytics contract file paths must use
`fileURLToPath(new URL(..., import.meta.url))`, not URL `pathname`.

Frontend servers take version, commit and apiVersion from the freshly built
`dist/manifest.json`, rather than the launcher's static API defaults.
The shared stand's Make frontend server also receives `VC_APPLICATION_DEV=1`;
see the frontend configuration and build boundary below.
Readiness failures include the last 4 KiB / 20 lines of the failing service log.
In supervised `run` mode this diagnostic is written to stderr before rollback stops
the service groups, so an operation runner can retain the bounded cause instead of
only the readiness error code. The `run` supervisor checks logs every five seconds:
files over 8 MiB retain a
4 KiB tail in `.log.1` and are truncated in place so open append descriptors
continue writing to the same file. Startup also checks this limit.

Everything belongs to the stand directory `SISLEXA_STAND_HOME` (default
`$SISLEXA_HOME/stands/<SISLEXA_STAND_NAME>`, name `local`; `SISLEXA_HOME` defaults to `~/.sislexa`): `src/<repo>` git
worktrees on branch `stand/<name>` created from the owner clones in
`SISLEXA_STAND_SOURCES` (default shared root or `$SISLEXA_HOME/dev`) at `SISLEXA_STAND_REF`
(default `origin/dev`), `data/`, `logs/<service>.log`, `run/<service>.pid`,
`components/` (generated by `scripts/component-installation.mjs` with the stand
ports; Core's `legacyScopes` also gets `kanban.core|events|exec`, as in
production) and `private/` (mode 700: generated secrets and the session secret
shared by Identity and Core). Dependencies are cloned from the owner clone's
`node_modules` (APFS clonefile) when `package-lock.json` is identical, otherwise
installed with `npm ci --prefer-offline`.

Ports are `SISLEXA_STAND_PORT_BASE` (default 31000) plus the production port
suffix (Core 31787, Kanban 31789, Make 31788, Identity 31798, …), Core UI on
`SISLEXA_STAND_UI_PORT` (default 35273) and the frontends on UI port + 8..10.
The Postgres database is `sislexa_stand_<name>` on `SISLEXA_STAND_PG`. When it is
created, `SISLEXA_STAND_SEED` (a `pg_dump -Fc` file) is restored once; sessions,
queued turns, conversations (unless `SISLEXA_STAND_KEEP_CONVERSATIONS=1`) and
remote machines' presence are cleared, and `SISLEXA_STAND_USERS_PASSWORD`, if set,
becomes every user's test password.

The LLM Runner comes only from `SISLEXA_STAND_RUNNER_FILE` (default
`$SISLEXA_HOME/config/dev-stand/runner.env`, mode 600) with
`VC_LLM_RUNNER_CLAUDE_URL`, `VC_LLM_RUNNER_CODEX_URL` and `VC_LLM_RUNNER_TOKEN`;
the start fails without it. Model tool callbacks (Make, KB, Kanban MCP) use
`127.0.0.1` stand addresses, so the runner must run on the same machine.

To show the stand in the preview of another instance's Make, use the thin-client
stand (Kanban `environments-service.md`): in that instance create a
`thin-client` environment for the Core UI project on the local machine with
`SISLEXA_CORE_URL` = the stand Core and `SISLEXA_TOKEN` = an API token issued by
the stand, create a dev stand on that environment and attach a Make conversation
of the Core UI project. The preview UI then runs from the conversation's Make
worktree while every API request goes to the stand's servers; the managing
instance is not restarted or reconfigured. Make edits that worktree only: the
thin-client stand supports the `core-ui` component, so a conversation in the
Core project cannot attach to it.

**Core conversations in Make.** On the managing instance, select a ready
Kanban `local-stand` environment on the project's primary machine and attach a
Make conversation for `sislex/voiceAIChat` (component `core`). Set the environment's
`SISLEXA_STAND_SHARE` to the absolute root of the managing dev instance. Make
creates the conversation checkout at `<reposRoot>/make-worktrees/<conversationId>`
and posts that path to `components/core/live`. Preview uses the stand gateway
through Core's stand proxy; editor and git operations use that same checkout.

`npm run dev:stand:run` (or `node scripts/dev-stand-local.mjs run`) starts the
stand and remains in the foreground for the agent's process supervisor.
SIGTERM/SIGINT stops the stand's service groups and exits 0; loss of Core or
Core UI stops the remaining services and exits 1. Startup failures also stop
the services. `SISLEXA_STAND_CORE_SOURCE`, `SISLEXA_STAND_CORE_UI_SOURCE` and
`SISLEXA_STAND_MAKE_SOURCE` select prepared checkouts for Core, Core UI and Make.
Each supplied path must contain `.git` and `node_modules`; preparation skips worktree
creation and dependency installation for that repository. In shared mode an external
Make source also starts its frontend build watcher and frontend server on port base +
802, and routes `make-ui` through that server. Core UI retains Vite HMR and Make API
retains `tsx watch`.

`SISLEXA_STAND_CORE_SOURCE` selects a prepared Core checkout:
no voiceAIChat worktree is created and its dependencies are not installed again.
Other repositories keep the normal source/dependency preparation, defaulting to
owner clones in the shared root (overridable with `SISLEXA_STAND_SOURCES`).
Kanban supplies the stand name, shared root, every attached component checkout, UI/gateway port and
reserved `SISLEXA_STAND_PORT_BASE`; Core and Make use base + 787 and base + 788.

**Shared mode.** `SISLEXA_STAND_SHARE=<root>` (for example `~/.sislexa/dev`, a
dev-mode instance with `env/secrets.env`, `env/core.env`, `env/make.env`) makes the
stand run only Core, Make and Core UI from its working copies, on that instance's
database. Everything else is reused from the shared instance: secrets and LLM Runner
settings from its env files, Identity, Kanban, Billing, Reader and the other
services from its `core.env` URLs, its session secret (so a login on one UI is
valid on the other; cookies on `127.0.0.1` are shared across ports) and a copy of
its component configuration (`<home>/components-shared`, owner-only modes kept)
whose Core↔Make links point at the stand. `VC_CORE_ID` stays the same, as required
for builds sharing a database. Data directories are `<home>/data/shared/{core,make}`,
so files written by one instance (attachments, Make workspaces) are not visible to
the other. The mode is stored in `<home>/mode.json`; switching modes requires
`npm run dev:stand:stop` first, and an empty `SISLEXA_STAND_SHARE=` returns to the
isolated stand (its own database is kept).

On startup, `scripts/dev-stand-local.mjs` records `share`, `corePort` and `uiPort`
in `mode.json`. On non-Windows, non-portable stands it generates `<home>/run.sh`
unless a custom launcher exists. The script supports start, stop, restart and
status with an optional service ID, for example `./run.sh restart core`.
For chat access to existing stands, run a development Core that serves
[the local conversation API](protocol.md#local-stand-conversations).

Limits of shared mode: machines connect to the shared instance's Core, so machine
operations through the stand Core see them offline. Make stand operations through
the stand Core fail with `make_request_denied`: Core passes Kanban one-time
`make_request_*` grants that live in the issuing Core's memory, and the shared
Kanban verifies them against its own `VC_CORE_URL` (the shared instance).

The local-stand lifecycle regression (`scripts/dev-stand-local.test.mjs`)
runs three independent scenarios at a time, each with its own checkout, home
and process groups. Port probes choose 20000–29999 and reserve all derived
ports against other scenarios in that test process; asynchronous start/stop
calls let their readiness probes progress concurrently. This is test-fixture
isolation, not a change to the stand's production port allocation.

### Login and locations on the stand machine

A stand's base environment is a Docker Compose project whose Postgres database
starts from a copy of the production database. `environment-sanitize.sql` then
clears every user's password (`must_change_password = 1`), replaces e-mail
addresses and makes the first account an administrator whose password is
`VC_ADMIN_PASSWORD` from the environment settings. Production passwords never work
on a stand. The hash is written by `environment_stand.scrypt_password_hash` in
Identity's `scrypt$<saltHex>$<hashHex>` format (node:crypto scrypt defaults, 16-byte
salt, 32-byte key); until 2026-10-10 the script used pgcrypto bcrypt, which Identity
never accepts, so no password opened a stand. `ensureAdmin` at Core startup uses
`INSERT OR IGNORE` and does not change an existing `admin` password.

The optional environment setting `VC_STAND_USERS_PASSWORD` (owner decision
2026-10-18, for example `1234`) gives every stand user, the administrator included,
that one test password after sanitization: `must_change_password = 0`, TOTP cleared,
unblocked. Absent or empty keeps the behaviour above. It is a deliberately public
test value, not a secret: the stand script does not mask it in stage logs. It only
exists on the stand provisioning path (`sanitize_sql` in `environment_stand.py`);
production never runs the sanitize step.

To set a user's password on a stand, compute the hash with the stand's own Identity
code inside its Core container and update `users` (never production), for example
the operator helper `sislexa-stand-password [compose-project] [user]`: it reads the
password from the terminal, calls `hashPassword` through `node --import tsx` with
`pg` on `VC_DB_URL`, clears `failed_logins`/`locked_until` and checks
`POST /api/session/login`. Other stand users get passwords from the stand
administrator through reset codes in the admin screen.

Stand runtime files are located as follows:

- the stand manifest and gateway log are in
  `~/.voicechat/dev/stands/<standId>/`;
- development processes and worktrees are under
  `~/.voicechat/dev-processes/`, whose registry is `registry.json`;
- the base environment's Compose directory is
  `<sislexa data>/projects/<projectId>/environments/stands/<baseId>/temporary/repository/`.

`npm run dev:gateway` runs a Node HTTP proxy without Docker. Supply
`SISLEXA_STAND_MANIFEST` (absolute manifest path), `SISLEXA_BASE_STAND_URL`
(the base stand's Caddy entry) and an allocated `SISLEXA_GATEWAY_PORT`.
`SISLEXA_GATEWAY_HOST` defaults to `0.0.0.0`, listening on both the host's LAN
and Tailscale IPv4 addresses. Operators must commission DNS, reachability and
access controls for those addresses; the launcher does not modify the host.
The gateway rewrites `Host` to the upstream and sends the browser's address as
`x-forwarded-host`. A request whose `Origin` equals the gateway address (a page
the gateway served) is forwarded with the upstream origin, so Core's same-origin
check accepts mutations at any stand address; foreign origins pass unchanged and
stay `origin_denied`. Without this, login at the Tailscale/LAN gateway address
failed with `origin_denied` (2026-10-08).

The agent-facing entry is `node --import tsx scripts/dev-gateway.mjs` (also
`npm run dev:gateway`). `--version` prints `1.0.0` and exits without requiring
environment configuration or opening a port. Its independently versioned Shared
contract is `DEV_GATEWAY_VERSION`, `DEV_GATEWAY_HEALTH_PATH` and `DevGatewayHealth`
in `devStand.ts`. Breaking CLI/health behavior requires a major version change.
The gateway reader accepts schema 1 with optional opaque owner `gateway` metadata.
Future top-level fields are ignored with a `dev_gateway_unknown_manifest_field`
warning naming only the field, never its value. Required fields, schema version,
component map and component entries retain strict validation.

`GET /__gateway/health` returns uncached JSON with `version`, manifest `standId`
and a `components` map of all registry IDs. Each entry contains `reachable` and,
when an HTTP response arrived, `statusCode`. Probes run concurrently with a
two-second total timeout per upstream, using its registry readiness path. A dev
component with a URL is probed directly; other entries probe base Caddy. Thus a
base result proves Caddy reachability, not readiness of the component behind it.
Any HTTP status proves reachability; this is not authenticated acceptance.
Valid manifests return 200 even with unreachable upstreams; malformed/unreadable
manifests return 503 JSON with `error: invalid_dev_stand_manifest`. Other HTTP
methods return 405. Responses omit upstream URLs and credentials.
Health and proxy requests reread the file named by `SISLEXA_STAND_MANIFEST` on
every request, including atomic replacement; editing that file requires no
restart. Changing the launch environment's path requires relaunching the process.

Routing uses the longest matching, segment-bounded prefix in
`DEV_COMPONENT_REGISTRY`. A matching component with `source: dev` and a URL
receives the original path and query; otherwise the request goes to base Caddy.
This includes components with more specific prefixes than Core's `/api` even
when Core is overridden. HTTP bodies and SSE responses stream with backpressure;
WebSocket upgrades tunnel bidirectionally. Every new request/upgrade rereads and
validates the manifest, including atomic file replacement. Existing streams stay
on their original upstream. Invalid/unreadable manifests return 503; unavailable
HTTP upstreams return 502. There is no stale manifest cache.

`npm run dev:component` runs `tsx watch apps/server/src/index.ts`. It requires
explicit `VC_DATA_DIR`, `VC_DB_URL`, `VC_PORT` and `SISLEXA_STAND_URL` from the
stand allocation, preserving the copied stand's data/database settings. It maps
`VC_PORT`/`VC_HOST` to Core's `PORT`/`HOST` (default host `0.0.0.0`), selects remote
component modes and points external component/runner URLs at `SISLEXA_STAND_URL`.
That URL must be the base stand's Caddy entry, not the overriding gateway, to
avoid forwarding Core's own delegated requests back into itself. No data copy,
database provisioning, credential setup or persistent service installation is
performed by these commands. The owner supplies those resources before launch.
Values already present in the environment win (`??=`): Kanban's container swap
(`environments/devSwap.ts` in sislexa-kanban) passes the stopped base Core
container's own configuration with service URLs on the stand's `127.0.0.1` access
bridge, so only unspecified components fall back to `SISLEXA_STAND_URL`. `PORT`
from the agent is accepted when `VC_PORT` is absent.

The gateway routes `/internal` to Core as well as `/api` and `/ws`: Core UI owns `/`,
so with a dev Core UI an unlisted `/internal/kanban/core` request reached Vite (404)
and a dev Kanban using the gateway as its Core lost its RPC. Kanban's readiness path
in `DEV_COMPONENT_REGISTRY` is `/v1/health` (it has no `/api/health`).

Stand LLM runners (stand-dev-v1): `runner-work` and `runner-personal` belong to the
`local-runner` profile in `compose.stand.yml`, and Core/Kanban depend on them with
`required: false`. `scripts/prod/environment_stand.py` adds `local-runner` on the
primary unless both `VC_LLM_RUNNER_CLAUDE_URL` and `VC_LLM_RUNNER_CODEX_URL` are
set (Kanban environment settings), so stands written by an older Kanban keep their
runners and an external runner leaves none running locally.

Release composition rejects B01 `isDevBuildVersion` versions before parsing or
writing pins, including package/archive versions. Owner pin checks also reject
dev versions in manifests, tools and lock entries. Desktop renderer provenance
rejects dev versions even when the embedded renderer and Core UI versions match.
These builds are valid only within a dev stand, never release inputs.

## Production file migration and cutover

`scripts/prod/environment-files-snapshot.sh [--since <timestamp>] <directory>`
archives the existing `voicechat-server-data` volume through a disposable
`debian:bookworm-slim` container running GNU tar. The source mount and container
root are read-only; networking is disabled. The script never starts Core. It
creates a private (`0600`) archive and emits JSON lines with stage/status plus
`path`, byte `size`, `sha256` and `since` on success. Failure removes the partial
archive. `DOCKER` can select a Docker executable (also used by adapter tests).

Record a UTC timestamp **before** the initial snapshot. `--since` passes this
boundary as a single GNU tar `--newer` argument, selecting files whose mtime or
ctime changed, including metadata changes. This delta overlays additions and
updates; it does not encode deleted paths. If files were deleted during the copy
window, use a fresh full archive into a clean target volume for exact parity.
Check transferred size and SHA-256 before provisioning. The helper image must be
available on both machines (or downloadable before maintenance begins).

`environment-provision.sh --operation <id> --snapshot <db-archive>
--files-archive <base.tar> --files-archive <delta.tar>` restores the database and
sanitizes it, then extracts file archives in argument order into the validated
stand `VC_DATA_VOLUME`, before the application `start` stage. Files-only restore
is also supported. Archive input is streamed into tar; extraction errors stop
provisioning at `restore` (exit 28). A volume mounted by a running container or
the production volume is rejected. Use a clean target for the initial restore;
restoring over a stopped existing stand is intended for ordered deltas.

For cutover, an operator calls `POST /internal/maintenance` on old Core with
`{ "readOnly": true, "reason": "production migration" }` using the Core
`admin.rpc` service grant (or `VC_INTERNAL_TOKEN` in legacy mode). Verify
`/api/health.readOnly`, let existing jobs finish, take final database/files
snapshots, restore, and verify the new environment before switching DNS/address.
Cancel cutover with `{ "readOnly": false, "reason": "" }`. The gate blocks new
REST/WS writes; it does not drain already running jobs or external writers and
resets on Core restart. These scripts prepare migration artifacts; they do not
perform DNS changes or commission production automatically.

## Production database snapshots for stands

The exclusion list includes `user_memory_facts`, `memory_turn_refs`,
`user_memory_consents` and `user_memory_settings`. This keeps all revisions,
including superseded text, source metadata and fact-to-turn links, out of
stand data.

For a database restore, retain the latest [memory deletion journal](server-internals.md#user-memory)
independently of the backup. The default path is the database filename with
`.memory-deletions` appended. Set `VC_MEMORY_JOURNAL` to an existing journal
when mounting it separately. All processes using the same database must see
the same journal. A missing registered file or mismatched UUID prevents startup.

`scripts/prod/environment-snapshot.sh <directory>` runs only in the production checkout and
creates a mode `0600` PostgreSQL custom archive in the explicitly supplied directory. It emits
JSON lines and reports the archive path, byte size, and SHA-256. Table data excluded from the
archive is listed in `scripts/prod/snapshot-exclude.txt`; the ownership test requires that file
to exactly match `SNAPSHOT_SENSITIVE_TABLES` in `apps/server/src/db/ownership.ts`.
Before dumping, the script asks PostgreSQL for the foreign-key closure of those tables and
excludes the data of every table that references them, recursively: rows pointing at excluded
`agents` rows (`project_machines`, `machine_storages`, `conversation_workspaces` and others)
made `pg_restore` fail on 7 foreign keys, so every snapshot restore exited 1 (environments U03).

A primary stand provision may receive `--snapshot <archive>`. After images are prepared and
before the application start, `environment_stand.py` starts only the stand PostgreSQL service,
waits up to 120 s for `pg_isready` (a new container accepts connections only after initdb),
refuses restoration unless its public schema is empty, restores with `pg_restore` (on failure
its stderr tail goes to the private `restore.log` next to `VC_ENVIRONMENT_OVERRIDES`), and applies
`environment-sanitize.sql`. Sanitization replaces user email addresses, clears credentials,
sets the first account as administrator with `VC_ADMIN_PASSWORD`, and disables stored SMTP and
external-integration settings. The Python interpreter used by the stand scripts must provide
`hashlib.scrypt` for Identity-compatible password hashes. Apple's Command Line
Tools Python may omit it, causing snapshot restoration to fail during password
sanitization. For local scripts and gates, put a Python build with scrypt support
first in PATH so subprocesses and shell scripts use the same `python3` (verify
with `python3 -c 'import hashlib; assert hasattr(hashlib, "scrypt")'`).
Snapshot archives are transport artifacts: the caller owns their
one-time transfer and deletion; these scripts never inspect or modify any other checkout or
directory.

## Managed environment secret storage

The `kanban` Compose service receives `VC_ENVIRONMENT_SECRET_KEY` through
`${VC_ENVIRONMENT_SECRET_KEY:-}`. Operators must configure a persistent 64-hex
AES-256-GCM key before commissioning managed environments. An empty default does
not generate or rotate a key. Kanban owns encryption and decryption; Core stores
the supplied ciphertext in `environment_settings` and never needs the key.
Keep the key with the database recovery material: losing or replacing it makes
existing encrypted settings unreadable. Do not put it in logs or operation steps.

`VC_VPN_SECRET_KEY` (64 hex) reaches the `voicechat` service (embedded machines) and the `machines`
service the same way, from the production `.env`; it encrypts the owner's administrative Tailscale
credential (docs/kb/machines.md). Without it VPN routes fail and environment links stay on agent
tunnels. Generate it on the production host and keep a copy with the recovery material.
Kanban's environments-v2 secret service rejects missing or invalid configuration
with `503 Environment secret storage is not configured`.

The Core storage migration and Compose variable forwarding do not commission a
stand or deploy the matching Kanban worker. Those are subsequent operator steps.

## Delivery-control release tooling (S0 B05)

`scripts/delivery-release.mjs` exposes the versioned tooling adapter for exact-SHA
owner gates, immutable release-set manifests and observed OCI application releases.
It reuses the existing application catalog, public release contracts and Docker
deployment/rollback adapter. `scripts/delivery-release-lock.py` holds the same host
flock as Core/UI deployment; the durable journal fences epochs, deduplicates
completed effects and blocks new releases after an uncertain outcome until explicit
observation proves recovery. No product runtime or production release is changed
by installing the tooling. The host must provide a trusted live lease verifier and
run authorization before effects can execute.

[Protocol, configuration and B06 handoff](../delivery-release-adapter.md) document
the exact commands, evidence and supported scope. The initial deployment adapter
handles existing OCI applications with unchanged data formats. Independent browser
activation uses its existing owner interface and requires B06 commissioning;
irreversible migrations fail closed. Isolated no-op, failed-release recovery,
interrupted reconciliation and real process-lock tests do not constitute a
production rollout or acceptance of S0.

## Controlled deployment operation status

`voicechat-deploy --operation-id <id> --expected-commit <full-sha>` adds an
idempotent operation to the existing detached deployment entrypoint. Its initial
JSON `accepted` response is only a launch acknowledgement. Read the durable result
with `--status-operation <id>`. The journal defaults to
`/var/lib/voicechat/deploy-operations` (private mode 0700);
`VC_DEPLOY_OPERATIONS` selects a separate commissioned environment. The existing
Core/UI host lock remains authoritative; do not acquire it again around this CLI.

A controlled operation requires a clean exact HEAD after `git pull --ff-only`,
a known full previous runtime SHA, successful Compose completion, component
readiness and a healthy `application.applicationId=core` response with the exact
expected full commit. Moving main causes failure before Docker. An identical
operation ID/request returns its stored record without deploying again; changed
SHA, release metadata or environment identity is rejected. States distinguish
`accepted`, `running`, `failed`, `uncertain`, `succeeded` and `recovered`. Failed
preflight is not deployment success; only verified runtime completion produces
`succeeded`.

Delivery Control additionally supplies `--delivery-fence /protected/input.json`.
The frozen launcher pins this operator-owned private envelope before detaching,
checks its expected previous Core commit while holding the host lock, and checks
the live lease before Git updates, every Docker invocation and successful
completion. The envelope binds the operation, candidate manifest hash, run,
environment and exact previous/target commits. A revoked lease or changed input
stops further commands; if effects have begun the result remains uncertain.
See the envelope contract in [delivery-release-adapter.md](../delivery-release-adapter.md#detached-source-deployment-authority).
Reconciliation of such an operation requires a new envelope with the same
immutable transition and live `reconcile` authority. An unfenced reconciliation
cannot clear its journal. Plain manual invocations retain the existing behavior.

The controlled-deployment and UI-delivery regression fixtures use private
directories under `DELIVERY_ATTEMPT_ROOT/tmp`, or `SISLEXA_HOME/tmp` outside
delivery (default `~/.sislexa/tmp`), rather than the home directory root.
Their shared helper reclaims only matching test directories older than one hour;
see [deployment regression checks](testing-operations.md#deployment-failure-regression-checks)
for permissions, cleanup boundaries and the SIGKILL regression.

`--reconcile-operation <id>` acquires the same host lock and observes health and
readiness without deploying. After confirmed Compose completion it can record the
exact intended runtime as succeeded, or the exact previous runtime as recovered.
Recovery is not successful release acceptance. A known nonzero Compose exit is
persisted before observation. If health reports the exact previous commit and
component readiness passes, the launcher automatically records `recovered`,
preserving the failed exit code and leaving `composeCompleted` unset. The next
controlled deployment can then start. Reconcile also closes historical failed
operations with a nonzero `exitCode` and the exact previous runtime without
requiring `composeCompleted`; it cannot accept the intended commit without
successful Compose completion. If command completion is unknown (including
SIGKILL during Compose), observation alone cannot clear the barrier.

The Dockerfile configures npm fetch retries (three retries, 10–60 second backoff)
for transient download errors, including vendor archives. The Release Center
entrypoint `scripts/prod/release-manager-deploy.sh` builds Core synchronously
after owner-image pinning, with the selected release's application metadata.
Docker output and a nonzero build exit return directly to the build step, before
the detached deployment or health polling starts. The detached launcher retains
its host lock and reuses the build cache during Compose up. Pending/uncertain records block new controlled
operations and must not be deleted to retry. Normal legacy invocations remain
available for existing callers; delivery-control must use the controlled form.

For a known nonzero Compose exit that left **every** pre-deployment container
unchanged, an operator can run `python3 scripts/prod/recover_unchanged_deployment.py
--operation <id> --project <compose-project> --services <complete-prior-service-list>`.
The default is observation only; `--apply` records `recovered`, never `succeeded`.
It holds the existing host and journal locks, requires the deployment PID to be
absent, verifies the exact previous Core commit and component readiness, and
requires the complete service inventory to be running and healthy with creation
and start times before the operation. Missing, extra, replaced, restarted or
unhealthy containers, unknown command completion and Delivery Control fences
require a different recovery procedure. The original failure and exit code are
preserved in `operator-recoveries/<id>.json` under the private journal directory;
the operation retains its failed exit code and does not claim Compose completed.
Docker's nanosecond timestamps are normalized to microseconds before parsing so
the same proof works on production hosts with Python 3.9/3.10; operation time
boundaries remain milliseconds.
Recovery also binds the operation's health endpoint to the selected `voicechat`
container before reading health or writing a receipt. Docker must use a local
Unix socket; the recorded URL must be plain HTTP on a literal loopback address
at `/api/health`, without credentials, query or fragment. Its host port and IP
family must match a published binding of Core's configured `PORT` (8787 by
default). Health requests bypass proxies and reject redirects. A DNS name,
reverse proxy, host networking, remote Docker daemon or another stack's published
port cannot provide this proof and requires a different recovery procedure.
Matching Core commits alone cannot link one stack's health to another stack's
container inventory. Rejected target checks preserve the uncertain journal and
create no recovery receipt.
This tooling change is validated with disposable fixtures and is not a live Core
rollout or evidence that S0 is accepted.

## Controlled browser UI deployment authority

`voicechat-ui-deploy delivery /protected/envelope.json` adds a fenced operation
under the existing Core/UI flock. The envelope binds the expected previous UI
generation/release, exact Core commit, target release and raw manifest bytes to
a coordinator operation. The installed container CLI must describe version 2;
the same expected generation reaches its activation CAS. Live authority is checked
before Docker calls and terminal observation. `delivery-status OPERATION_ID` reads
the private durable journal, which defaults to `/var/lib/voicechat/ui-delivery`.

A renewed reconcile lease observes without installation or activation. The bound
activation actor and runtime generation resolve lost replies; unknown completion
keeps the barrier. Known staging cleanup failures persist and are retried without
reactivation. Successful results require complete cleanup, unchanged Core
container identity and the exact healthy Core commit. The broker still owns archive
provenance, gateway asset evidence and authenticated acceptance. See the
[controlled UI protocol](../delivery-release-adapter.md#controlled-browser-ui-owner-entrypoint).
This owner change alone is not production deployment or completion of B06.

Any failure exits 1 with a single stderr line
`ui_delivery_rejected: step=<step>: <ExceptionClass>` (steps: `lock`, `journal`,
`envelope`, `verify`, `container`, `contract`, `preflight`, `staging`, `copy`,
`activation`, `observation`, `cleanup`). It never prints paths, tokens or child
output; a failed child command raises `CommandFailed` that keeps its exit code and
stderr tail only on the in-process exception. Inspect the operation with
`delivery-status` before retrying. `scripts/browser-ui-release.test.mjs` runs the
owner with python3 fake `docker`/`verify` commands and a 120 s per-command budget;
a failing command reports `code`, `signal`, `killed`, `stderr` and `stdout`.

## Independent browser release rollout (2026-09-22)

Core 0.1.327 (`38dbc3b5adf81aaa4d952c5135bb490978c30f9c`) was deployed through
`voicechat-deploy` at 16:01:59 UTC. The initial mechanism deployment replaced only
Core; a comparison of 27 container identities preserved every other container.
All nine managed components passed readiness, and provider grants, revocation,
consumer RPCs and published panel assets passed production probes. The persistent
Compose chain selects `prebuilt-0.1.327.yml` and retains the existing Desktop/client
overlay. Core API/data versions remain 1.1.0/1.0.0.

The verified pre-deployment database dump was restored in an isolated local DB;
rollback configuration/image records are stored under
`/var/backups/voicechat/sislexa-core-ui-327-20260922T160126Z`. The fallback bundle
remains Core UI 1.0.0; browser-only activation has its own manifest and lifecycle.
The first 1.1.0 browser archive was rejected because macOS tar inserted AppleDouble
files after manifest generation. Active UI state stayed unchanged. The owner
publisher now disables filesystem metadata and verifies the packed inventory;
the corrected 1.1.1 archive passed verification after extraction on Linux.

Browser UI 1.1.1 (`28f9fb728cfefbd6dad60e5730fbcf80aae217fb`) is active through
`voicechat-ui-deploy`. Installation, rollback to the bundle and reactivation kept
Core container `b3d63a418efd` and its start time `2026-09-22T16:01:53.828534699Z`
unchanged. Measured server commands took 1.8–2.2 seconds to install, 1.2–1.4 seconds
to roll back and 1.2–1.7 seconds to activate. These are deployment smoke timings,
not latency guarantees. Both legacy bundled assets and versioned release assets
remained available, and root HTML used `no-store`.

Real Chromium acceptance kept an old bundled tab open through the switch: its
unsent draft survived and a previously unloaded Admin screen opened afterwards.
A fresh tab loaded the new versioned entry and the same persisted draft. The probe
must wait for the selected conversation and draft persistence before switching;
input visibility alone can precede asynchronous chat initialization. Users and
standalone Account, Make, Image Studio and both Reader panels passed production
checks without JavaScript errors. Repeated Users/signup API requests returned 200
in 65–105 ms; the Users page opened in 2.3 seconds in that sample. Temporary users,
sessions and conversations were removed. The UI release and archive are published
at https://github.com/sislex/sislexa-core-ui/releases/tag/v1.1.1.


## Core UI owner rollout (2026-09-22)

Core 0.1.326 (`457b62607cba9162cae27f97cb78be3969deaa41`) consumes Core UI 1.0.0
from `sislex/sislexa-core-ui`, source `e5f926d300313c9088c78b35f69026daaa3980aa`.
`VC_WEB_DIR` is `/app/node_modules/@sislexa/core-ui/web`. The runtime image contains
no former Core UI/browser source workspaces. Desktop 1.0.3 consumes the same
renderer; its downloadable installer is pinned in `client-artifacts-0.1.326.yml`.

The installed `voicechat-deploy` completed successfully. Only the Core container
was replaced; the other service container IDs and images were preserved. The
persistent Compose configuration selects `prebuilt-0.1.326.yml` and the matching
client overlay. Core API/data contracts remain 1.1.0/1.0.0. A verified backup was
restored into an isolated database before rollout; rollback inputs remain under
`/var/backups/voicechat/sislexa-core-ui-326-20260922T112218Z`.

Production acceptance verified the exact UI artifact, Users/Account, tool panels,
image storage, provider grants/revocation, companion execution, installer hashes,
Desktop login and Codex completion. Temporary probes were cleaned up.

## Lazy chunks after an update

A tab opened before an update asks for chunks of the former release («Не удалось открыть экран» under every message on
sislexa.by, 2026-12-30). Core copies the bundled `/assets` to `<data>/browser-ui/bundled-assets` at start and serves
missing names from there; a file is dropped two weeks after the last release that contained it (`browserUi/keptAssets.ts`).

## Independent browser UI installation

The browser release mechanism is installed by a normal Core deployment. After
that, UI-only changes use `voicechat-ui-deploy`; they do not build or restart Core.
`scripts/prod/install.sh` installs this launcher. It uses the existing `voicechat`
container and the same host deployment lock as `voicechat-deploy`. Installation
copies the owner artifact to temporary storage, assigns it to the server's `node`
user, and runs the release command as that user so persisted assets remain
readable by the API process.

Persistent state defaults to `<VC_DATA_DIR>/browser-ui`; `VC_BROWSER_UI_DIR` can
override it. `releases/<id>/` contains validated immutable files and `active.json`
is replaced atomically under a writer lock. Activation records its actor, previous
release and generation. Installation rejects links, unlisted/missing/corrupt
files, dirty provenance, incompatible APIs and reuse of an ID with a different
manifest. A failed validation leaves the active release unchanged. Direct CLI
calls use `npm run ui:release -- <command>` inside the Core environment. The host
`voicechat-ui-deploy install` command accepts the extracted owner artifact directory,
not the `.tgz` archive; Release Center performs this extraction in its disposable
staging directory before invoking the command.

```bash
voicechat-ui-deploy status
tar -xzf /absolute/path/to/owner-browser-archive.tgz -C /absolute/path/to/extracted-owner-browser-artifact
voicechat-ui-deploy install /absolute/path/to/extracted-owner-browser-artifact
voicechat-ui-deploy rollback
voicechat-ui-deploy activate --release bundled
voicechat-ui-deploy activate --release <version>-<full-source-sha>
```

Project owners can perform the same install, rollback and bundled-fallback
operations from Release Center. The server requires `VC_GITHUB_TOKEN` for the
private `sislexa-core-ui` release catalog and asset download. Release Center
accepts a published semantic version rather than a caller-supplied URL, resolves
the exact tag commit, transfers the archive to the production machine and keeps
a durable idempotent audit record. A successful operation proves that the Core
container identity and start timestamp did not change.

Deploy the owner-built directory containing `manifest.json`, `index.html` and its
assets. The owner builds with the release-specific base, not the legacy `/assets/`
base. The command preflights the live Core compatibility endpoint and requires
Core to acknowledge the new generation. Existing releases are retained for open
tabs and rollback. A Core upgrade can reject a previously selected UI; the runtime
then keeps a verified in-memory selection or the bundled UI. The configured
activation generation remains visible so the operator can explicitly select a
compatible release or `bundled` without restarting the API.

Verification must compare Core container ID/start time before and after install
and rollback, check `/ui/runtime.json`, root HTML and versioned assets, and probe
`/api/health` and authenticated API routes. Unit/CLI tests and a real Chromium
consumer test cover switching, old-tab lazy imports/drafts, simultaneous HTML
requests, rollback and API authentication. Production acceptance is recorded
in the rollout section above.

## Development preview operation

Development preview is disabled unless the kanban process has `VC_DEVELOPMENT_PREVIEW_ENABLED=true`. Configure `VC_DEVELOPMENT_PREVIEW_IMAGE` to a trusted image containing matching Linux `/app/node_modules`, and `VC_DEVELOPMENT_PREVIEW_GUARD_IMAGE` to the network guard built from `apps/server/docker/development-guard.Dockerfile`. Both accept immutable `sha256:<id>` or repository digest references, never mutable tags. The selected production Runner must expose scoped grants and be reachable from the gateway container.

Each run gets a hash-derived Compose project, an internal application network, an egress gateway, private dependency/test-data volumes, resource limits, a read-only source snapshot and dropped application capabilities. A privileged-capability guard (NET_ADMIN only) owns the application's network namespace and permits outgoing HTTP only to the fixed gateway. The gateway publishes a dynamically allocated loopback application port and forwards only text-generation requests to the selected Runner. Its egress network has explicit gateway priority; Docker Desktop can otherwise return an unpublished port for a multi-network service.

Build the guard with `docker build -f apps/server/docker/development-guard.Dockerfile -t development-preview-guard apps/server/docker`, inspect its immutable ID, then configure the kanban process. A cached compatible base can be selected with the build argument `BASE_IMAGE`.

Use the run's preview status/logs tools for diagnosis. `feature_disabled`, `isolation_rejected`, `gateway_unavailable`, `docker_missing`, `docker_unavailable`, `network_unavailable` and `health_timeout` identify distinct startup failures. Application logs are bounded and redact current scoped/test secrets. After process restart, raw container logs are not exposed without the in-memory redaction values.

Stop through the run API/MCP first; it revokes the Runner grant, closes Chromium, runs `docker compose down --volumes --remove-orphans` against that run's generated Compose file, and deletes only its disposable snapshot directory. The collector retries known failed cleanup on machine reconnect. Inspect candidate orphan containers with `docker ps -a --filter label=com.docker.compose.project=<exact-vc-dev-name>`; do not run global volume prune. Lost persisted metadata requires operator reconciliation rather than guessing paths.

An opt-in real integration test is available with `VC_TEST_DEVELOPMENT_DOCKER=1 npm run -w @voicechat/server test -- src/ci/developmentPreviewDocker.integration.test.ts`. It uses a cached runtime image (override `VC_TEST_PREVIEW_IMAGE`) and a local `chat447-network-guard` image, a synthetic gateway and SQLite seed, then checks restart, blocked egress, source exclusions and cleanup. It does not invoke production CLI.

Пошаговый рантайм-гайд — `docs/docker.md`. Здесь то, что важно понимать до правок.

## Браузерные проверки задач: пара переменных

`VC_BROWSER_PREVIEW_BASE` (сервер) и `VC_BROWSER_PREVIEW_ORIGIN` (browser-runner)
задают один и тот же адрес сервера внутри сети compose (по умолчанию
`http://voicechat:8787`). Сервер по нему строит адрес прокси превью для
изолированного Chromium, а раннер по нему доверяет серверу как оркестратору.
Значения обязаны совпадать: разошлись — и браузерная проверка задачи молча
показывает белый экран с `ERR_BLOCKED_BY_CLIENT`, потому что SSRF-гейт раннера
режет адрес после DNS-резолва. Подробности —
[features/playwright-reader.md](features/playwright-reader.md).

### Операторские алиасы Web Reader

`VC_BROWSER_HOST_ALIASES` — операторский список точных пар публичный `host:port` → внутренний транспорт. В `docker-compose.yml` он передаётся `voicechat`, standalone-сервису `reader` и `browser-runner`, поэтому embedded и remote Web Reader используют ту же конфигурацию, что Chromium. Reader разбирает переменную через security-модуль browser-runner и передаёт карту в `/api/preview` (`apps/web-reader/src/module.ts`, `apps/web-reader/src/routes/previewProxy.ts`). Это нужно, когда сохранённый публичный URL доступен с хоста, но hairpin-запрос из контейнера таймаутится и раньше превращался в 504.

Алиас не расширяет пользовательские права на сеть: исходный публичный hostname проходит SSRF-проверку на каждом редиректе, внутреннюю цель выбирает только заранее настроенная оператором точная пара, а прямые loopback/private URL, другой порт, смешанный публично-приватный DNS и редиректы во внутреннюю сеть остаются запрещены. В переписанном ответе остаётся исходный публичный адрес, внутренняя цель клиенту не раскрывается.

## Образ

Core's `Dockerfile` builds Core-owned server, Kanban, Machines, Admin,
Automation and Storybook targets. Extracted services use immutable images built
in their owner repositories; there are no Core build stages for LLM Runner,
Chromium, Voice, Make, Readers, Identity, Billing or Image Studio.

The backend runs TypeScript through `tsx`, so the runtime keeps its source,
installed dependencies and built host UI. Native `better-sqlite3` requires the
Debian/glibc build toolchain. Product panels and Web Recorder are verified
owner-built assets, never compiled from a copied owner workspace. Recorder
assets are served at `/web-recorder/` outside the host SPA fallback.

Core installs no Claude/Codex, Whisper or Piper binaries. Runner images own their
pinned tools. The Core entrypoint retains `gosu` for data-volume ownership and
runs the service as `node`. Local `browser-runner:local` consumes
`SISLEXA_BROWSER_RUNNER_IMAGE` or the pinned Reader image; it no longer invokes a
removed Core Docker target. Operators can build that image in the Reader repo
and set the override when private registry credentials are unavailable.

`VC_LLM_RUNNER_CLAUDE_URL`, `VC_LLM_RUNNER_CODEX_URL` and
`VC_LLM_RUNNER_TOKEN` configure remote execution and management. Runner 0.3.1 is
the pinned management-compatible release. Core no longer creates local CLI
profiles when these endpoints are absent. Legacy authentication/volume migration
notes below describe historical layouts; active production uses the independent
runner host and owner deployment procedure.

## Аутентификация CLI живёт в контейнере

Core boundary: сервер видит только HTTP API
исполнителя и bearer-токен к нему.

## HTTPS по IP

`getUserMedia` (микрофон) работает только в secure-контексте, а у прода нет
домена. Поэтому рядом с приложением стоит Caddy с `tls internal` и
`default_sni <ip>` (браузер при заходе по голому IP не шлёт SNI). Сертификат
локального CA — предупреждение браузера принимается один раз. Порты 80→443
редиректом. Локальный CA и сертификаты — в томе `vc-caddy`.

## Ротация логов контейнеров

Все семь сервисов основного `docker-compose.yml` используют общий YAML anchor
`default-logging`: драйвер `json-file` ограничивает один файл 10 МБ и хранит не
более трёх файлов на контейнер. Настройка относится к `voicechat`, `stt-runner`,
`automation-runner`, обоим LLM runner, `tts-runner` и `caddy`; источник истины —
`docker-compose.yml`.

## Память контейнера — это не просто лимит

`mem_limit` читается автоопределением ресурсов через cgroup и напрямую включает
или выключает распознавание речи (см. `stt-tts.md`). При `1g` доступна модель
`small` и TTS; для `small+medium` нужно `1536m`, для `large-v3-turbo` — 2 ГБ+.
Меняешь `mem_limit` — знай, что меняешь набор возможностей приложения.

Production-хост имеет 2 CPU, поэтому лимит `cpus` любого сервиса в
`docker-compose.yml` не должен превышать `2`. Большее значение Docker отклоняет
при создании контейнера (`range of CPUs ... only 2 CPUs available`) ещё до
запуска health check; для `stt-runner` установлен лимит `cpus: 2`.

## Переменные окружения

Core Compose sets `VC_DATA_DIR=/data`, so startup uses the mounted volume and
skips home-directory migration. When running Core directly without `VC_DATA_DIR`,
the default is `~/.sislexa/server`. If that path is absent, Core moves an existing
`~/.voicechat-server` directory there on first use. For a legacy symlink, Core
creates a new link to the resolved storage location and leaves the old link intact.

Production deploy treats checkout `.env` as the source of runtime credentials
it defines. `compose_env.py` recognises `VC_*` names containing a `TOKEN`, `KEY`,
`SECRET`, `PASSWORD`, `CREDENTIAL` or `CREDENTIALS` underscore-delimited
component (for example `VC_GITHUB_TOKEN`, `VC_GITHUB_TOKEN_KEY` and credential
file paths). An inherited credential that the checkout `.env` also defines is
removed from the Compose child environment, and the adapter does not copy it from
its own dotenv parser either: Docker Compose reads and interpolates it from
`.env`, so a stale copy exported by `/etc/voicechat/production.env` cannot
override a rotated checkout value. Credentials present only in the runner
environment pass through unchanged; `VC_APPLICATION_STORAGE_TOKEN` written by
`storage-provision.sh` into `production.env` is the production example (release
0.1.633 failed at build when every inherited credential was stripped). Rotate
credentials in the checkout configuration, then recreate the affected services
through the normal deploy entrypoint.

`deploy.sh` resolves the adapter as `$REPO/scripts/prod/compose_env.py`. The
script runs as an installed copy (`/usr/local/bin/voicechat-deploy`, content-addressed
copies in `/usr/local/lib/voicechat`), and a neighbouring `/usr/local/bin/compose_env.py`
from an older install lacks newer commands: release 0.1.634 failed with
`usage: compose_env.py … {get,chain,applications,run}` before containers were recreated.

`deploy.sh` unsets only these shadowed names (`compose_env.py secret-keys`, reading `.env` in the checkout) in its Compose subshell before
calling the existing authority-fenced Docker function. The release-manager
wrapper uses `compose_env.py run --deployment` for config and build as well.
Ordinary `run` calls retain environment-provided credentials for local/stand
workflows; the deployment flag confines this isolation to release operations.
An explicit `--file` is forwarded to Compose as `--env-file`. Release metadata
(`VC_RELEASE_VERSION`, `VC_RELEASE_COMMIT`, `VC_APPLICATION_*`),
`VC_APPLICATIONS`, generated profiles/modes and Docker/Compose connection
settings retain their intended environment overrides. Regression coverage in
`scripts/prod/test_compose_env.py` inspects both child environments and verifies
rotated dotenv credentials with Docker Compose config when Compose is available.


Core configures GitHub access for Make in `GithubService`.

Stand Git fetch and push use the machine's Git credentials. For an App-backed
`merge_dev`, grant the installation read access to checks, commit statuses and
metadata plus write access to contents and pull requests on the bound repository.
See [GitHub access](data-auth.md#github-access).
`VC_GITHUB_TOKEN_KEY` enables encrypted personal/project tokens;
`VC_GITHUB_APP_ID`, `VC_GITHUB_APP_INSTALLATION_ID` and
`VC_GITHUB_APP_KEY_FILE` enable Sislexa App access. The key file must be readable
inside the Core runtime. `VC_GITHUB_APP_ORG` defaults to `sislexa-projects`;
`VC_GITHUB_CREATE_LIMIT_PER_HOUR` defaults to 10 and
`VC_GITHUB_ORG_USER_QUOTA` to 50. Missing secrets disable the corresponding
GitHub mode with an explicit error. `docker-compose.yml` forwards the App ID,
installation ID, organization, key-file path and token encryption key into Core;
secrets still require operator provisioning. `github_make_projects`, like
`github_projects` and `github_users`, is excluded from production database
snapshots because it stores encrypted token overrides. Both exclusion sources
must agree: `apps/server/src/db/ownership.ts` (`githubSecrets`) and
`scripts/prod/snapshot-exclude.txt`. Compose forwarding alone does not provision
the App key file inside the container. `VC_GITHUB_TOKEN` is a separate existing
setting; it does not replace the Make-specific `VC_GITHUB_TOKEN_KEY` encryption
key or the GitHub App settings consumed by `GithubService`.
For operator comparisons and pull requests, Core tries `VC_GITHUB_TOKEN` if the
App cannot issue a token. If `github_token_unavailable` appears with HTTP 422,
check the App installation's repository access and whether Core has a nonempty
release token.
GithubService snapshots its environment at construction and keeps installation
tokens only in process memory. Restart Core after changing the App ID or private
key to discard cached tokens and load the new configuration. No new environment
variable or database migration is required for the cache.
See [GitHub access](data-auth.md#github-access).


Standalone file storage is enabled in Core with
`VC_FILE_STORAGE_MODE=remote`, `VC_FILE_STORAGE_URL=https://storage.example.org`
and `VC_FILE_STORAGE_SERVICE_TOKEN_FILE=/run/secrets/file-storage-service`.
The URL must be an HTTP(S) origin without credentials, path, query or fragment.
The token file must contain the Core-to-Storage service credential; its contents
are read at startup and are never logged. `embedded` continues to use
`VC_FILE_STORAGE_NODES`; `off` remains the default. The standalone Storage URL
is independent of the `VC_APPLICATIONS` browser-entry URL, although deployments
normally point both at the same service origin.

**Playwright Reader отдельным сервисом (2026-09-09).** В compose приложение
`playwright-reader` включено по умолчанию, как Make: образ `voicechat-playwright-reader`,
стадия `playwright-reader-runtime`, порт 8797. У ядра уже заданы
`VC_PLAYWRIGHT_READER_MODE=remote` и `VC_PLAYWRIGHT_READER_URL=http://playwright-reader:8797`.
После объединения со студией картинок порт 8796 оставлен ей; разные значения
по умолчанию позволяют запускать оба standalone-процесса на одном хосте.
Новые обязательные строки в `.env` не нужны: сервис получает существующие
`VC_INTERNAL_TOKEN` и `VC_BROWSER_RUNNER_TOKEN`. Его `VC_CORE_URL` ведёт на ядро,
`VC_BROWSER_RUNNER_URL` — на Chromium. Своей БД, тома данных и MCP-секрета у него нет.
Caddy направляет `/api/browser/*` в приложение; при заходе на порт ядра эти пути
переправляет `playwrightReaderBridge/proxy.ts`. `/internal/*` снаружи закрыты.

В dev/desktop режим по умолчанию `embedded`. Для отдельного процесса вне compose
ядру нужны `VC_PLAYWRIGHT_READER_MODE=remote`, `VC_PLAYWRIGHT_READER_URL` и общий
`VC_INTERNAL_TOKEN`; приложению — `VC_CORE_URL`, тот же токен, URL/токен browser-runner.
Запуск: `npm run -w @voicechat/playwright-reader start` (`PORT=8797`, `HOST=127.0.0.1`).
`VC_BROWSER_PREVIEW_BASE` задаёт доступный Chromium адрес прокси (fallback —
`VC_MCP_PUBLIC_BASE`, затем `VC_CORE_URL`); он должен совпадать с разрешённым
`VC_BROWSER_PREVIEW_ORIGIN` раннера. Отдельный Web Reader обращается к приложению
при режиме remote либо к RPC ядра при embedded; его собственный режим независим.
Для возврата compose к embedded надо также убрать прямой маршрут Caddy в приложение.

**Make отдельным сервисом (`docs/plans/make-standalone.md`, 2026-09-07).** В compose Make — сервис
`make` (образ `voicechat-make`, стадия `make-runtime`, порт 8788, `mem_limit 512m`, healthcheck
`/v1/health`), ядро работает в `VC_MAKE_MODE=remote`. Общие переменные обоих сервисов —
`VC_INTERNAL_TOKEN` (Bearer `/internal/*`) и `VC_MCP_SECRET` (секрет `/mcp/*`): дефолты локальные,
для прода задай случайные в `.env`. У ядра ещё `VC_MAKE_URL=http://make:8788` и
`VC_MAKE_MCP_PUBLIC_BASE` (адрес Make глазами контейнера исполнителя, по умолчанию `VC_MAKE_URL`);
у Make — `VC_CORE_URL=http://voicechat:8787` и `VC_DATA_DIR` на **тот же том** `vc-data`
(мастерские лежат в `/data/make`, ядро в них не пишет — миграции данных нет). Пути Make доходят
двумя дорогами: Caddy направляет `/api/make*`, `/api/preview/make*`, `/p/*`, `/s/*` в `make:8788`
напрямую, а при заходе портом 8787 мимо Caddy их переправляет само ядро (`makeBridge/proxy.ts`).
`/internal/*` Caddy отвечает 404, ядро без токена — 401. Перекатить один Make:
`docker compose up -d --build make` — ядро при этом не трогается (Release Center пока пересобирает
всё; отдельный профиль — круг 4 плана). Без compose (dev, desktop) `VC_MAKE_MODE` не задан → Make
встроен в процесс ядра, как раньше.

**Студия картинок отдельным приложением (2026-09-09).** Workspace `apps/image-studio`,
сервис compose `image-studio`, образ `voicechat-image-studio`, target `image-studio-runtime`,
порт 8796, healthcheck `/v1/health` (имя сервиса и `VC_RELEASE_VERSION`), память 512 МБ.
У ядра в compose `VC_IMAGE_STUDIO_MODE=remote`, `VC_IMAGE_STUDIO_URL=http://image-studio:8796`;
у студии — `VC_CORE_URL`, общий `VC_INTERNAL_TOKEN` и `VC_DATA_DIR=/data`. Прежний каталог
`/data/image-studio` доступен через том `vc-data`, переноса формата данных не требуется.
Caddy ведёт `/api/image-studio/*` и `/g/*` в студию напрямую, порт 8787 — через прокси ядра;
`/internal/*` снаружи закрыт. UI собирается с общим web-клиентом. Обновить только студию:
`docker compose up -d --build image-studio`. Вне compose режим ядра по умолчанию embedded;
standalone запускается `npm run -w @voicechat/image-studio start` с теми же переменными
(каталог можно задать через `VC_IMAGE_STUDIO_DATA_DIR`). На один каталог запускается один
экземпляр студии: слоты генераций и лимиты попыток пароля живут в памяти процесса.
The standalone process also requires `VC_MCP_SECRET`, shared with the core and
forwarded by `docker-compose.yml`. The core embeds that secret in a private,
conversation-scoped MCP URL passed only to the selected LLM runner. A missing
secret now fails standalone startup instead of exposing an unusable MCP endpoint.

**Канбан отдельным сервисом (`docs/plans/kanban-service.md`, 2026-09-07).** Профиль compose `kanban`
использует образ `ghcr.io/sislex/sislexa-kanban:<commit>` из репозитория `sislex/sislexa-kanban` (публикует `scripts/owner-release-publish.mjs --source`, выбирается на вкладке «Приложения» как выпуск из одного образа); текущий закреплённый — Kanban 0.2.13, SHA `8d64d6317b185c29c1c1fece166ce4d607d6ffac` включает сервер, переносимый пакет Projects, тесты кластера, перенесённые из Core, уборку снимков QA, передачу коммита production в регрессию релиза, сборку релиза из выбранных выпусков приложений (`VC_GITHUB_TOKEN`) окружения с конфигурациями и операциями (environments-v1, этап 1) и управляемые окружения с настройками, секретами, проверкой готовности машины, созданием и удалением стенда (environments-v2, этап 2: C06–C09, C12); с 0.1.4 `stand.env` пишет зарезервированные `COMPOSE_PARALLEL_LIMIT=1`, `COMPOSE_BAKE=false` и `VC_KANBAN_MODE=remote`, которых требует `scripts/prod/environment_stand.py` (иначе шаг `config` падает с `unsafe build settings`, а ядро стенда выключает Kanban); с 0.1.6 — внешние задачи доски, окружения на нескольких машинах и стенд из снимка прода (environments-v3 C17–C19); с 0.1.7 отвязанные команды (применение, сервер снимка, обновление агента) открывают сессию без `setsid` — на macOS через `perl POSIX::setsid`; с 0.1.8 ошибки снимка и его передачи содержат код выхода и последнюю строку вывода (без разового токена); с 0.2.0 — этап 4 окружений: реплики модулей, связи по VPN или туннелю, поочерёдное применение с откатом, перенос прода и переключение (environments-v4 C27, C28), а удаление стенда передаёт роль машины (`--role module` для машин модулей); с 0.2.1 машины окружения, кроме основной, проверяются по порогам машины модулей (5 ГиБ диска, 2 ГиБ памяти минимум, 4 ГиБ рекомендуется); с 0.2.2 доступ из локальной сети находит частный адрес физического интерфейса, когда маршрут по умолчанию занят exit node VPN; с 0.2.13 после деплоя прода удаляются неиспользуемые образы (кроме образов предыдущего выпуска) и старые резервные копии, а диск прода проверяется раз в 30 минут с уведомлением проекта; с 0.2.12 подмена Make на стенде без данных Make начинается с пустого каталога; с 0.2.11 подмены стенда разработки получают расшифрованные секреты стенда и путь к Docker для данных Make, база знаний Kanban; с 0.2.10 проверка места на машине сборки и проде перед созданием релизной ветки и деплоем (`release_disk_low`, подтверждение владельцем), асинхронные операции стенда разработки с настройками стенда и адресами шлюза; с 0.2.9 стенды разработки, гейт задачи и режим разработки (dev-lane-v1 C03, C07); с 0.2.8 подключение базы знаний репозитория к проекту через модули Core и shared 0.1.23; с 0.2.7 подготовка задачи в проекте без базы знаний (обзорная заготовка базу не подключает) и shared 0.1.19; с 0.2.6 снятие VPN-доступа при удалении окружения — отдельный шаг с кодом ошибки и маршрут повтора; с 0.2.5 повторная подготовка удаляет связи прошлого прогона, сообщение об ошибке скрипта стенда сохраняется у шага; с 0.2.4 подготовка запрашивает VPN-доступ окружения до создания связей, удаление его снимает; с 0.2.3 связи к одной службе сервера публикуются одним портом (две и больше реплик модуля); с 0.1.5 preflight managed-релиза и этап `directories` стенда сравнивают `environment.json` как JSON-значение, а не строку (shared 0.1.15 поменял порядок ключей `parseEnvironmentManifest`, и побайтовое сравнение блокировало любой деплой прода сообщением «Managed preflight не пройден»)
(переопределяется через `SISLEXA_KANBAN_IMAGE`), порт 8789. Core не собирает этот образ.
По умолчанию профиль выключен: у ядра `VC_KANBAN_MODE=embedded`, кластер живёт
в процессе ядра, как раньше. Включение: в `.env` задать `VC_KANBAN_MODE=remote` и `VC_DB_URL` (общая база
**только Postgres** — файл SQLite из двух процессов не открыть), поднять
после проверки и публикации образа — `docker compose --profile postgres --profile kanban up -d`.
У ядра `VC_KANBAN_URL=http://kanban:8789`
и `VC_KANBAN_MCP_PUBLIC_BASE` (адрес MCP канбана и CI-команд глазами исполнителя); у канбана —
`VC_CORE_URL`, общие `VC_INTERNAL_TOKEN`/`VC_MCP_SECRET`, `VC_MCP_PUBLIC_BASE` = адрес ядра (MCP машин, KB
и превью остаются у ядра), адреса раннеров LLM/браузера, SMTP и **тот же том** `vc-data` (скриншоты QA и
вложения читаются с диска). Пути канбана снаружи идут только через ядро — Caddy их не выделяет: под
`/api/projects/*` у ядра свои роуты (git-панель, KB), а права проекта проверяет preHandler ядра по пути;
ядро переправляет остальное в `kanban:8789` (`kanbanBridge/proxy.ts`), канбан перепроверяет сессию через
`/internal/whoami`. Откат — убрать `VC_KANBAN_MODE` (данные те же, база общая).

**Board assistant Delivery Control credential.** The `kanban` service reads
`DELIVERY_CONTROL_ASSISTANT_TOKEN_FILE` (default
`/run/kanban-secrets/delivery-control-assistant.token`). This file holds a
Delivery Control coordinator operator credential scoped to the intended project.
The operator provisions that credential through the coordinator's credential
management procedure and securely installs it as `delivery-control-assistant.token`
in `VC_KANBAN_SECRETS_DIR` (default `/etc/voicechat/kanban`), with mode `0400`
and ownership allowing the Kanban process to read it. Never print the credential
or include its contents in commands, logs, or documentation. Compose already mounts
this directory read-only at `/run/kanban-secrets`; an overridden file path must be
readable inside the container. Configure `DELIVERY_CONTROL_URL` for the coordinator.
Without the assistant credential, the assistant only reports that Delivery Control
is not connected. Provisioning the credential and commissioning the connection are
operator steps; adding this Compose setting does not perform them.

**Pinned archives are not in git (2026-10-18).** `vendor/*.tgz` moved to the immutable assets of the public
GitHub release `vendor` of sislex/voiceAIChat; `package.json`/`package-lock.json` reference
`https://github.com/sislex/voiceAIChat/releases/download/vendor/<asset>.tgz`, so `npm ci` (local, Dockerfile,
Release Center, stands, agents, Delivery Control workers) downloads and checks lockfile `integrity` with no
extra step (`.npmrc` retries 5×). The repository had grown to ~866 MB from 272 committed archive versions;
large clones broke on GitHub `fetch-pack` disconnects. `scripts/vendor-store.mjs` (`npm run vendor:fetch|publish|check`)
fills `vendor/` from the cache `~/.cache/sislexa/vendor` for tools that read archive bytes (A07, shared-chat
artifacts, owner-release-publish `--from-core`). Uploading is an explicit opt-in: `release-composition apply --publish`,
`contracts-release ... --publish` (required for a Core pin) or `npm run vendor:publish`; it needs `gh` write auth.
The only GitHub adapter (`ghVendorPublisher`) refuses to run under a test runner (`NODE_TEST_CONTEXT`, `VITEST`,
`JEST_WORKER_ID`, `NODE_ENV=test`), and tests inject fake publishers: on 2026-10-18 a test run of the first version
uploaded fixture archives to the real release (removed by the coordinator).
Legacy `file:vendor/` specs remain accepted by the pin tools. `vendor:check` (in `test:tooling` via
`vendor-store.test.mjs`) fails if an archive is tracked. History was rewritten on 2026-10-18 and every
branch force-pushed, but the stale task branch `SK-19` (main of 2026-10-16) was pushed again from a
pre-rewrite clone and kept the old 3640-commit history, so every clone still downloaded ~750 MB. It was
deleted on 2026-10-27 (bundle backup `~/.local/state/sislexa/history-rewrite/SK-19-backup-20261027.bundle`
on the operator Mac); a fresh clone is ~29 MB. `vendor-archives.test.mjs` TC-04 fails when any archive is
tracked or any commit in the history of `HEAD` adds `*.tgz`, so a branch built on the old history cannot
pass the gate (rebase it onto `origin/dev`). GitHub push rulesets are unavailable for this user-owned public
repository.

**Publishing owner releases with archives (verified 2026-10-03).**
`scripts/owner-release-publish.mjs --source` reads `artifacts/integrity.json` as
`{ packages: [{ name, version, filename, commit, sha256, integrity }] }`. Core UI (PR #34) and Desktop
(PR #12) `scripts/pack.mjs` write exactly this form, so publication needs no hand-made file; the
script still recomputes and cross-checks sha256/integrity from the archive bytes. Releases up to Core
UI 1.4.13 / Desktop 1.0.16 were published with a regenerated file and `--skip-pack`; Core UI 1.4.14 /
Desktop 1.0.17 used the files written by `pack:release` unchanged. A single `apply --dir` may also
include an image-only release (Kanban): it rewrites `deploy/tools.lock.json` and the compose image.
Pushing an owner image needs a GHCR login with `write:packages`; a GitHub token with only
`repo`/`workflow` scopes logs in but `docker push` is rejected ("does not match expected scopes").
Core pins the same bytes under
the asset name `<name>-<v>-<sha256[0:12]>.tgz`. Core UI `pack:release` runs `gate:release` itself, so
running it on the release commit before merge yields both the required gate and the archive. To pin in
Core, put each release's `sislexa-release.json` and archive into its own subdirectory and run
`node --import tsx scripts/release-composition.mjs apply --dir <dir>` (`<dir>` is the parent of those
subdirectories); `apply` rewrites the version,
commit, hashes and vendor files but not `provenance.requires`/`provenance.dependencies`, which must be
copied from the archive's `release-source.json` (e.g. Desktop `requires.coreUi`, embedded Core UI commit).

**Машины отдельным сервисом (`docs/plans/machines-service.md`, 2026-09-07).** Профиль compose `machines`
(образ `voicechat-machines`, стадия `machines-runtime`, порт 8793, точка входа
`apps/server/src/machines/standalone/index.ts`). По умолчанию выключен (`VC_MACHINES_MODE=embedded`).
Включение: `VC_MACHINES_MODE=remote` и `VC_DB_URL` (Postgres) в `.env`, `--profile postgres --profile machines`.
У ядра `VC_MACHINES_URL=http://machines:8793`; у процесса машин — `VC_CORE_URL`, общий `VC_INTERNAL_TOKEN`,
`VC_PUBLIC_URL`, тот же том `vc-data`. Компаньон-агенты ничего не меняют: они ходят на публичный хост `/agent`,
ядро переправляет их WebSocket в процесс машин само (Caddy без изменений); REST машин и установщики ядро
проксирует туда же. Откат — убрать `VC_MACHINES_MODE` (агенты переподключатся к ядру сами).

**Админка отдельным сервисом (2026-09-07).** Профиль compose `admin` (образ `voicechat-admin`, стадия
`admin-runtime`, порт 8794, точка входа `apps/server/src/admin/standalone/index.ts`), у ядра
`VC_ADMIN_MODE=remote` + `VC_ADMIN_URL=http://admin:8794`. Требует `VC_DB_URL` (Postgres); у процесса —
`VC_CORE_URL`, общие `VC_INTERNAL_TOKEN`/`VC_MCP_SECRET`, `VC_MAKE_URL`, при вынесенных машинах —
`VC_ADMIN_MACHINES_URL=http://machines:8793` (иначе машины читаются у ядра). Деплой из админки по-прежнему
выполняет ядро (сокет host-side API у него). Откат — убрать `VC_ADMIN_MODE`.

**Распределённый стенд (2026-09-08).** Что где может жить и что для этого нужно:

| Процесс | Точка входа / образ | Режим у ядра | Нужно процессу | Общий том с ядром |
|---|---|---|---|---|
| ядро (чат, БД-миграции, CLI-раннеры, WS клиентов) | `apps/server/src/index.ts`, `server-runtime` | — | `VC_DB_URL` (Postgres), `VC_INTERNAL_TOKEN`, `VC_MCP_SECRET` | — |
| Make | `apps/make/src/standalone`, `make-runtime` | `VC_MAKE_MODE=remote`, `VC_MAKE_URL` | `VC_CORE_URL`, общие токен и секрет, свой `VC_DATA_DIR` (мастерские `/data/make`) | нужен, если Make раньше работал встроенным — мастерские лежат в `/data/make` ядра |
| студия картинок | `apps/image-studio/src/standalone`, `image-studio-runtime` | `VC_IMAGE_STUDIO_MODE=remote`, `VC_IMAGE_STUDIO_URL` | `VC_CORE_URL`, общий токен, `VC_DATA_DIR` | для прежних галерей нужен доступ к `/data/image-studio`; после переноса каталога общий том не требуется |
| канбан | `sislex/sislexa-kanban`, локальный `sislexa-kanban:<commit>` | `VC_KANBAN_MODE=remote`, `VC_KANBAN_URL`, `VC_KANBAN_MCP_PUBLIC_BASE` | `VC_CORE_URL`, `VC_DB_URL`, токен, секрет, `VC_MCP_PUBLIC_BASE` (адрес ядра), адреса раннеров LLM и браузера, `VC_MAKE_URL`, SMTP | нет: вложения читаются через порт ядра, скриншоты QA — свой каталог |
| машины | `apps/server/src/machines/standalone`, `machines-runtime` | `VC_MACHINES_MODE=remote`, `VC_MACHINES_URL` | `VC_CORE_URL`, `VC_DB_URL`, токен, `VC_PUBLIC_URL` | нет: установщики — из образа, перенос хранилищ — свой файл |
| админка | `apps/server/src/admin/standalone`, `admin-runtime` | `VC_ADMIN_MODE=remote`, `VC_ADMIN_URL` | `VC_CORE_URL`, `VC_DB_URL`, токен, секрет, `VC_MAKE_URL`, при вынесенных машинах `VC_MACHINES_URL`, SMTP | нет |
| Web Reader (прокси, MCP и iframe-рекордер) | `apps/web-reader/src/standalone`, независимый `build:app -- web-reader` | `VC_READER_MODE=remote`, `VC_READER_URL`, `VC_READER_MCP_PUBLIC_BASE` (также канбану) | `VC_CORE_URL`, `VC_INTERNAL_TOKEN`, `VC_MCP_SECRET`, `VC_PLAYWRIGHT_READER_URL`; БД не нужна | нет: кадры и данные у ядра; cookie сайтов в памяти Reader |

Сеть: Postgres доступен всем процессам; ядро ходит к каждому соседу по его URL, соседи — к ядру по
`VC_CORE_URL` (whoami, RPC, ленты событий); снаружи всё идёт через публичный хост ядра (Caddy → ядро →
прокси), агенты подключаются к публичному `/agent`. Процесс машин держит постоянный WebSocket к ядру и
админке — ему нужен входящий доступ от них. Порты по умолчанию: 8787 ядро, 8788 Make, 8789 канбан, 8793
машины, 8794 админка, 8795 Web Reader. Одновременный старт всех процессов на одной базе безопасен: схему Postgres
ставит тот, кто первым взял advisory-замок (`VoiceChatDb.init()`), остальные ждут (2026-09-08 — до этого два процесса
могли упасть deadlock-ом на `CREATE TABLE IF NOT EXISTS`). Что остаётся у ядра принципиально: чат и ходы модели, WS клиентов, миграции схемы,
раздача web-клиента, сокет деплоя host-side API. Откат любого процесса — снять его `VC_*_MODE` у ядра.

**Прод на Postgres с 2026-09-08 12:06 UTC.** Профиль `postgres` включён постоянно через `COMPOSE_PROFILES=postgres`
в `.env` чекаута (там же `VC_PG_PASSWORD` и полный `VC_DB_URL=postgres://voicechat:…@postgres:5432/voicechat`), поэтому
штатный `voicechat-deploy` поднимает Postgres вместе со всем. Перенос делался так: пробная копия на живой базе
(`VACUUM INTO /data/prod-copy.db` внутри контейнера ядра → `docker compose run --rm --no-deps -w /app/apps/server
voicechat node --import tsx src/db/copyToPostgres.cli.ts --sqlite /data/prod-copy.db --url …`), затем
`docker compose stop voicechat`, свежий снимок, `DROP SCHEMA public CASCADE; CREATE SCHEMA public;` в Postgres,
чистая копия (72 с, 113 таблиц, расхождений 0), `VC_DB_URL` в `.env`, `docker compose up -d voicechat` с
`VC_RELEASE_VERSION`/`VC_RELEASE_COMMIT` в окружении (иначе метаданные релиза обнулятся). Простой — 108 с.
База в Postgres — 639 МБ (в файле SQLite 5,2 ГБ живых данных было ~1 ГБ, остальное — пустые страницы после
чистки событий). Откат: убрать `VC_DB_URL` из `.env` и поднять `voicechat` — файл `/data/voicechat.db` не тронут,
но записи после переключения останутся в Postgres. Снимок `/data/prod-copy.db` можно удалить через несколько дней.
Проверка переключения: `SELECT MAX(last_seen) FROM agents` в Postgres растёт, mtime `voicechat.db` стоит.

Полный разбор — `apps/server/src/config.ts` (одна функция `loadConfig`).
Группы: `PORT`/`HOST`; данные и артефакты (`VC_DATA_DIR`, `VC_MODELS_DIR`,
`VC_WHISPER_CLI`, `VC_PIPER_*`, `VC_WEB_DIR`, `VC_WEB_RECORDER_DIR`); раздача сборок
(`VC_AGENT_APP`, `VC_DESKTOP_APP`); первый админ (`VC_ADMIN_PASSWORD`); база на Postgres вместо SQLite (`VC_DB_URL=postgres://…`,
см. [data-auth.md](data-auth.md#схема)); пороги
памяти (`VC_MIN_MEM_STT`, `VC_MIN_MEM_TTS`); входящий gateway
(`VC_CLAUDE_GATEWAY_BACKEND`, `VC_CLAUDE_UPSTREAM_URL`,
`VC_CLAUDE_UPSTREAM_API_KEY`, `VC_CLAUDE_UPSTREAM_AUTH`, `VC_CLAUDE_MODEL_MAP`); GitHub PR merge (`VC_GITHUB_TOKEN`).
`VC_CLAUDE_MODEL_MAP` — JSON-объект; невалидный JSON валит старт с понятной
ошибкой (это осознанно, а не баг). `VC_MCP_PUBLIC_BASE` задаёт базу MCP-URL,
которые сервер отдаёт контейнеру-исполнителю (`/mcp/remote-bash`, `/mcp/kb`,
`/mcp/ci-commands`); без неё в dev/тестах остаётся текущее loopback-поведение
`http://127.0.0.1:<PORT>`. В compose она задана дефолтом `http://voicechat:8787`
и **обязательна**: без неё CLI в контейнере исполнителя стучится в собственный
localhost, где сервера нет, и инструменты `mcp__remote__*`/`mcp__kb__*` просто не
появляются у модели — без ошибки в ленте. Симптом со стороны пользователя:
модель отвечает «remote недоступен, обратитесь в поддержку», а перезапуск машины
и переподключение агента ничего не меняют, потому что машина тут ни при чём.
Сервер теперь предупреждает об этой связке в лог на старте
(`mcpBaseMisconfigured`, `apps/server/src/mcp/publicBase.ts`).

## Прод

### External runner ownership at the September 2026 release checkpoint

Live inspection on 2026-09-20 confirmed that core runs release `0.1.309`
(`5169e54033b2`) with a clean production checkout. Its Compose chain includes
`/etc/voicechat/playwright-reader-recovery.yml` and
`/etc/voicechat/llm-runner-external.yml` after the repository's `docker-compose.yml`.
Both `/etc/voicechat/production.env` and the runtime checkout's `.env` retain
that chain. LLM runner relays are managed separately; a core release must preserve
these overrides and must not recreate the legacy local work/personal runners.
Do not rerun `scripts/prod/install.sh` to deploy an ordinary release: that installer
replaces `production.env`, including additional operator-managed configuration.
Use the installed `voicechat-deploy` entrypoint and verify the effective services
before deployment and the release version/commit afterward.

Этот раздел — инструкция для запросов **«обнови прод»**, **«обновить production»**,
**«обновить контейнер»**, **«пересобрать контейнеры»**, **«задеплоить main»**,
**«задеплоить master»** и **«перезапустить прод»**. Боевой branch этого репозитория
называется `main`. Упоминание `master` в запросе относится к `main`.
В `scripts/prod/deploy.sh` обычный запуск выполняет `git pull --ff-only`
в текущем checkout хоста. Он не выбирает последнюю готовую ветку Release Center.
Сетевые git-операции деплоя (`pull`, `fetch --tags`) идут через `git_network`:
при обрыве связи с GitHub (timed out, Failed to connect, Recv failure и т.п.) до
четырёх попыток с паузами 20 с; прочие ошибки git не повторяются. Так же
`scripts/release-train-run.mjs` повторяет сетевые git-команды поезда, включая
догрузку объектов partial clone при `checkout` (`GIT_NETWORK_FAILURE`).
`DeployTrigger.trigger()` в `apps/server/src/routes/admin.ts` не принимает номер
релиза. В Release Center выбор ветки передаётся отдельно в `releases.start`
(репозиторий sislexa-kanban, `apps/server/src/routes/releases.ts`).
Статус `ready` подтверждает подготовку. После запуска сверяйте версию и SHA
из `/api/health` с целевой веткой и статусом выпуска в Release Center.

В ходе модели такой запрос выполняется только
отдельным MCP-инструментом `mcp__kb__deploy_prod`, а не через remote shell.
Инструмент не принимает аргументов: владельца берёт из серверного контекста
текущего хода, непосредственно перед запуском перечитывает его роль и блокировку
из БД и разрешает вызов host-side `DeployTrigger` только незаблокированному
`admin`. Bearer-токен сессии модели, CLI и удалённому shell не передаётся.
Результат — `accepted`/`running`; отказ и недоступность host API возвращаются
структурированной ошибкой без запуска команды.

Для ручного обслуживания: ssh на прод-хост (сейчас 89.125.68.35). **`target.path`
из настроек Release Center (сейчас `/root/ChatAI`) — это корень данных, а не
чекаут**: внутри лежат `.voicechat`, `chats`, `projects`, `global`, а `.git` там
нет вовсе. Каталог, из которого поднят compose и который обновляет деплой, задан
переменной `VC_REPO_DIR` в `/etc/voicechat/production.env` — это
`<target.path>/projects/<projectId>/environments/production/temporary/repository`
(ниже обозначен как `$PROD`). Проверено на живом проде: рабочий каталог
контейнера `voicechat` совпадает с `VC_REPO_DIR`. Чтобы **обновить
контейнер** на production, обновить прод целиком или пересобрать прод-контейнеры,
всегда выполняй **только `voicechat-deploy`**: нельзя заменять его прямым
`docker compose up`, `docker compose up --build` или ручным перезапуском.
Если команда ещё не установлена, её ставит `bash scripts/prod/install.sh` (см.
ниже).

Перед запуском проверь, что это правильный прод-чекаут на ветке `main`, рабочее
дерево чистое и установлен штатный скрипт:

```bash
cd $PROD
git branch --show-current       # ожидается ветка релиза, например release/0.1.184
git status --short              # ожидается пустой вывод
command -v voicechat-deploy     # ожидается /usr/local/bin/voicechat-deploy
```

После проверок запусти деплой, дождись записи об успехе в логе и обязательно
проверь итоговый health-check:

```bash
voicechat-deploy                # вернётся сразу, деплой идёт в фоне
tail -f /var/log/voicechat-deploy.log
curl -fsS http://127.0.0.1:8787/api/health
```

Успешный результат — в логе есть `деплой успешен`, health-check отвечает без
ошибки. Внутри `voicechat-deploy` выполняются `git pull --ff-only`, обязательная
проверка серверного тома и `docker compose up -d --build`; затем сам скрипт ждёт
`/api/health` до 5 минут. Так обновляются `voicechat`, `runner-work`,
`runner-personal` и `caddy`, а фоновый процесс переживает обрыв канала (см. ниже).

Серверные данные `/data` хранятся в Docker-томе с постоянным именем
`voicechat-server-data`; имя не зависит от каталога checkout или Compose project
name. Тот же том подключён read-only к `runner-work` для переноса CLI-профилей.
`voicechat.db` и `session.secret` являются единым обязательным комплектом:
непустой постоянный том проходит проверку обычного непустого файла для обоих
объектов и SQLite `PRAGMA integrity_check`, после чего всегда имеет приоритет и
не изменяется данными старых томов.

Если постоянный том пуст, deploy ищет прежние Compose-тома по метке
`com.docker.compose.volume=vc-data`. Пустые тома игнорируются; отсутствие
непустого источника означает чистую установку. Ровно один непустой источник должен
содержать корректный обязательный комплект. Перед копированием всё содержимое
источника архивируется и проверяется в отдельном постоянном томе
`voicechat-server-data-backups`, затем копируется в всё ещё пустой канонический
том и повторно проверяется. Старый том не удаляется. Заполненный канонический том
делает последующие запуски идемпотентными и исключает повторное копирование.

Неполный или повреждённый постоянный/legacy-том, несколько непустых legacy-томов,
ошибка списка томов, backup, копирования либо итоговой проверки завершают deploy
ненулевым кодом до `docker compose up`. После частичного сбоя копирования
резервная копия остаётся для ручного восстановления, а следующий запуск
fail-closed остановится на неполном постоянном томе.

Тот же запуск доступен приложению через `POST /api/admin/deploy`. Внешний маршрут
защищён ролью `admin` и проксирует запрос в отдельный host-side systemd-сервис
`voicechat-deploy-api.service` через Unix-сокет
`/run/voicechat/deploy-api.sock`. Сервис принимает только фиксированный
`POST /deploy`, не принимает команду или аргументы из запроса и запускает только
`/usr/local/bin/voicechat-deploy`. Сокет примонтирован в контейнер `voicechat`,
поэтому контейнеру не выдаются Docker socket, каталог `$PROD` или
root-доступ. Успешный запуск возвращает `202 accepted`, занятый deploy-lock —
`409 running`, другой путь — JSON `404`, недоступный host API — `503`. Обработчик
логирует запросы как Unix-клиентов напрямую: `BaseHTTPRequestHandler.address_string()`
для AF_UNIX вызывать нельзя, поскольку он ожидает TCP-кортеж и роняет отправку
ответа с `IndexError`. Unit сохраняет `RuntimeDirectory` при рестарте сервиса:
иначе systemd пересоздаёт каталог, а уже запущенный контейнер продолжает видеть
старый inode bind-mount и получает `ENOENT` вместо нового сокета. Сам сокет принадлежит
UID `1000` (`node` в серверном контейнере) и GID `65532`: `gosu node` сбрасывает
supplementary groups процесса, поэтому одной настройки Compose `group_add`
недостаточно для доступа к сокету.

Секреты (`VC_ADMIN_PASSWORD`, upstream-ключи) задаются в shell/`.env` на сервере и
в репозиторий не попадают.

### Почему нельзя звать `docker compose up -d --build` напрямую

Любая команда, пришедшая через канал «модель → сервер → агент», живёт ограниченное
время: сервер передаёт агенту `timeoutMs` (MCP-мост `remoteBashMcp.ts` — 120 с по
умолчанию, максимум 300 с), а агент по истечении делает `SIGKILL`
(`apps/agent/src/exec.ts`). Через ssh похожая история — SIGHUP при обрыве сессии.
`docker compose up -d --build` в этот лимит не укладывается, и убийство приходит в
самую опасную точку: старый контейнер уже удалён, новый ещё **создан, но не
запущен**. `restart: unless-stopped` не помогает — политика рестарта применяется
только к контейнеру, который хоть раз стартовал.

Симптом (инцидент 2026-07-30): Caddy жив, `https://45.135.182.251/` отдаёт `502`,
`docker compose ps -a` показывает `voicechat` в `Created` без единой строки логов,
а имя контейнера получает хеш-префикс (`<hash>_voiceaichat-voicechat-1` — так docker
разводит конфликт имён при пересоздании; префикс безвреден и уйдёт при следующем
полном деплое). Разовое лечение — `docker compose up -d`: образ уже собран,
не хватает только старта.

### Две линии защиты (`scripts/prod/`)

- `deploy.sh` → `/usr/local/bin/voicechat-deploy` — первым делом перезапускает себя
  через `setsid nohup` и возвращает управление, поэтому смерть канала деплою
  безразлична (проверено: `SIGKILL` по группе процессов родителя, потомок дошёл до
  конца). Дальше — `flock` (лок на дескрипторе, освобождается даже при `SIGKILL`),
  `git pull --ff-only`, `up -d --build`, ожидание `/api/health` до 5 минут; при
  неудаче в лог попадают `ps -a` и последние 50 строк логов контейнера.
- `watchdog.sh` → `/usr/local/bin/voicechat-watchdog`, systemd-таймер
  `voicechat-watchdog.timer` раз в минуту — поднимает контейнер, если тот в
  `created` или отсутствует. Из `exited`/`paused` **не** поднимает: это результат
  намеренного `docker compose stop`. Глушится файлом
  `$PROD/.deploy-paused`. Берёт тот же lock, что деплой, — во время
  деплоя не вмешивается. Лог: `/var/log/voicechat-watchdog.log`.
  The watchdog looks only at the service container (`com.docker.compose.oneoff=False`): the Core
  image carries the compose project and service labels, so a `docker run` from it — component
  token rotation starts one per component — matches the service filter and is `created` for a
  moment. A state must also survive `VC_WATCHDOG_RECHECK_SECONDS` (5). The script sources
  `/etc/voicechat/production.env` itself, because systemd's `EnvironmentFile` drops the
  `export NAME=value` lines that hold `COMPOSE_FILE` and `COMPOSE_PROFILES`, and runs
  `docker compose up -d --no-build --no-recreate --no-deps voicechat`: it starts what a
  deployment left behind and never recreates or stops a running service. Incident 2026-12-24
  22:23–22:30 UTC: a one-off container tripped the old filter, the plain `docker compose up -d`
  without the deployment environment tried to recreate services from another file set, left
  `created` duplicates that re-triggered it every minute and finally stopped Core and Kanban.
  Recovery: `docker start` the two containers and remove the never-started duplicates
  (`<id>_voiceaichat-…`). The host copy is installed by `scripts/prod/install.sh`; a deployment
  does not update it.

Установка/переустановка (идемпотентна): `cd $PROD && bash scripts/prod/install.sh`.
Установщик включает и перезапускает `voicechat-deploy-api.service`, чтобы новая
копия обработчика сразу вступила в силу; его журнал читается
через `journalctl -u voicechat-deploy-api.service`, а сам deploy продолжает писать
в `/var/log/voicechat-deploy.log`. `/usr/local/bin/voicechat-deploy` — стабильный
launcher: при каждом запуске он берёт актуальный `scripts/prod/deploy.sh` из
production checkout, сохраняет его как content-addressed неизменяемую копию в
`/usr/local/lib/voicechat` и запускает её. Поэтому обновление checkout не меняет
исполняемый файл посреди `git pull`, а исправления передачи release metadata не
застревают в старой установленной копии.

При отделении через `setsid nohup` launcher явно передаёт фоновой копии
`VC_RELEASE_VERSION`, `VC_RELEASE_SOURCE`, `VC_RELEASED_AT`,
`VC_RELEASE_COMMIT` и `VC_RELEASE_TASK` через `env`. Это часть контракта, а
не необязательное наследование shell-окружения: защищённый release помечает
источник как `protected-release`, и именно его каноническая версия должна дойти
до Compose. Обычный запуск без явной версии по-прежнему берёт строгий тег
текущего HEAD либо публикует неизвестную версию. Перед сборкой лог содержит
version, source, commit и task.

Интеграционный тест этого контракта в `scripts/affected-check.test.mjs` ждёт маркер
от отделённого через `setsid nohup` процесса с интервалом 20 мс максимум 500
попыток, то есть до 10 секунд. Ожидание прекращается сразу после успешного чтения
маркера; увеличен только запас времени теста, рабочая логика деплоя не менялась.

## Прод-каталог заодно рабочая копия — коммит там пушится сразу

`$PROD` — не только прод-чекаут, из которого `docker compose` собирает
образ, но и общая рабочая копия чат-сессий на этой машине. Второй писатель в `main`
— CI-раннер: шаг «Влить ветку задачи в прод-ветку» пушит мерж в `origin/main` из
клона в `repos_root`, а шаг «Обновить прод-контейнер» поднимает прод
**только `git pull --ff-only`** (см. [features/ci-runner.md](features/ci-runner.md)).

Отсюда правило: **закоммитил в `$PROD` — сразу `git push origin main`.**
Незапушенный локальный коммит проходит проверку на локальные изменения (дерево-то
чистое) и разводит ветки в момент, когда CI пушит свой мерж; `pull --ff-only`
падает с `fatal: Not possible to fast-forward` (код `128`), и ран встаёт на шаге
обновления прода. Лечится это на стороне прод-каталога — поднять локальный коммит
в `origin/main` (`git pull --rebase` + `push`, либо влить его через клон), а не
ослаблением `--ff-only`: прод обязан оставаться линейным продолжением `origin/main`,
иначе он собирается из кода, которого ни у кого больше нет.

Длинные правки и гейт держи в отдельном клоне (`docs/kb/features/ci-runner.md` →
`repos_root`), а прод-каталог используй как деплой-чекаут.

## Пересборка прода изнутри рана: собрать сразу, поднять отложенно

Задача «Пересборка прода» (автозадача учёта, `features/ci-runner.md`) выполняется
моделью в ране на том же хосте, где живёт прод, — то есть шаг пересборки убивает
контейнер, в котором работает сам раннер.

Раньше боевой шаг «Обновить прод-контейнер» отодвигал пересборку слепым
`PROD_REBUILD_DELAY=1600`. Задержка защищала **только тот ран, который её
запустил**, а прилетала в середину следующего: раны идут каждые 5–30 минут, и
06.08.2026 пересборка от рана CHAT-112 пересоздала контейнеры в 18:57:16, убив ран
CHAT-115 (он уже влил работу в `main`, но получил `failed`, а карточка откатилась
в To Do) и ран CHAT-116 на первом же шаге. В ленте это выглядит как «Машина
отключилась во время выполнения команды», дальше fix-loop бьётся в исчезнувший
`runner-work`; ретрай невозможен, если cleanup уже снёс рабочую копию.

Поэтому ожиданием управляет `scripts/prod/rebuild-when-idle.sh`, а не задержка:
1. `flock` на `/var/lock/voicechat-prod-rebuild.lock` — несколько отложенных
   пересборок схлопываются в одну, вторая увидит уже собранное дерево;
2. `docker compose build voicechat runner-work runner-personal` — контейнеры не
   пересоздаёт, поэтому идёт при живых ранах;
3. ожидание простоя: раз в 10 с считает раны в активных статусах
   (`queued`/`running`/`awaiting_input`) прямо в `/data/voicechat.db` через
   `docker exec`; недоступный сервер = активных ранов нет. По
   `VC_REBUILD_IDLE_TIMEOUT` (час) сдаётся с кодом `75` и **не** пересоздаёт
   контейнеры — образы уже собраны, поднять их можно позже;
4. `docker compose up -d` + проверка `/api/health` с хоста.

Проверка простоя повторяется прямо перед `up -d`: окно, в которое новый ран успевает
стартовать, сужено до секунд, но не закрыто совсем — мьютекс общего ресурса
(`isSharedResourceCommand`) живёт в процессе сервера, скрипт на хосте его не видит.

Руками зовут тот же скрипт отложенным сеансом: в лимит bash-моста (300 с) не
укладывается даже `build`.

```bash
cd $PROD && git pull --ff-only origin main
setsid nohup sh -c 'cd $PROD && ./scripts/prod/rebuild-when-idle.sh; echo EXIT=$?' \
  > /tmp/voicechat-prod-rebuild-<N>.log 2>&1 < /dev/null &
# ждать повторными дешёвыми вызовами: tail /tmp/voicechat-prod-rebuild-<N>.log
# (sleep внутри команды моста не помогает — таймаут убивает её вместе со sleep)
```

`docker compose build` не пересоздаёт контейнеры, поэтому его смерть по таймауту
безопасна — но и незаметна: образы остаются старыми, ошибки в ленте нет. Отсюда
`echo EXIT=$?` в хвосте сеанса: он единственный отличает «собралось и поднялось»
от «канал оборвался».
Сборка трёх образов (сервер и оба исполнителя) занимает единицы минут — серверная
стадия тянет whisper.cpp из исходников. Отложенному сеансу остаётся `up -d`
**без** `--build`: он поднимает готовые образы сервера и обоих исполнителей
(`voicechat`, `runner-work`, `runner-personal`, плюс `caddy`) и не зависит от
того, что к тому моменту случилось с общим прод-каталогом. Цена — в образы
попадает дерево на момент `build`, а собственный коммит рана доедет до прода
следующим деплоем; для правок документации это и нужно.

Проверку здоровья отложенный сеанс делает **с хоста**, по опубликованному порту
`8787` (`http://127.0.0.1:8787/api/health`), — как `scripts/prod/deploy.sh`.
Изнутри серверного контейнера её сделать нечем: в образе нет ни `curl`, ни `wget`.
И результат всей второй фазы виден только в её логе — к моменту `up -d` ран уже
закрыт, в ленте этого нет. Лог поэтому именуется по задаче: боевой шаг берёт
`/tmp/voicechat-prod-rebuild-$TASK_KEY.log`. Общее имя раньше приводило к тому, что
две пересборки писали в один файл одновременно (два `EXIT=0` в одном логе) и
разобрать, какая из них что сделала, было нельзя.

## Версия и метаданные выпуска в интерфейсе

Контракт release metadata определён в `packages/shared/src/protocol.ts`: `GET
/api/health` вместе с nullable-версией и ISO-временем выпуска отдаёт короткий Git
SHA и связанную задачу как nullable-значения. Канонический номер выпуска приходит
в контейнер через `VC_RELEASE_VERSION`; это отдельная сущность от `AGENT_VERSION`
компаньон-агента. `VC_RELEASED_AT` позволяет передать точное время сборки. Если дата
не передана, сервер фиксирует время старта нового контейнера — для обычного
prod-деплоя это и есть время обновления.

Штатные `scripts/prod/deploy.sh` и `scripts/prod/rebuild-when-idle.sh` обновляют
Git-теги и ищут на собираемом `HEAD` строгий тег `vX.Y.Z`. Защищённая публикация
release-ветки передаёт её проверенную версию непосредственно в production deploy как
`VC_RELEASE_VERSION`; скрипты сохраняют это значение, поэтому опубликованная версия
не зависит от наличия Git-тега на выбранном SHA. До запуска настроенной команды
`ReleaseManager` обновляет `/usr/local/bin/voicechat-deploy` из уже проверенного
`scripts/prod/deploy.sh`, если production-команда использует этот launcher. Это
мигрирует даже установленную старую копию, которая после `git pull` продолжала
исполнять собственный код и безусловно заменяла переданную версию историческим
fallback `0.1.0`. Стабильный launcher явно материализует version/source при переходе
в content-addressed runtime, а первый проход `deploy.sh` сериализует их в служебные
позиционные аргументы для `setsid nohup`; detached-процесс восстанавливает значения
до deploy-lock, Git и Compose. Поэтому старый launcher, env или compose-default не
может подменить проверенную ReleaseManager версию. Для обычного production deploy
источником служит строгий тег текущего `HEAD`: найденный номер без `v` становится
`VC_RELEASE_VERSION`. Если ни переданного значения, ни тега нет, compose передаёт
пустую строку, а health честно возвращает `version: null` вместо технического номера.
Перед Docker-сборкой лог содержит version, 12-символьный commit и источник
версии (`release-manager`, `explicit`, `git-tag` или `none`). Эти же скрипты
экспортируют `VC_RELEASE_COMMIT` с 12-символьным SHA. Из темы
последнего коммита они извлекают первое обозначение задачи вида `chat-149` или
`chatai-149` (разделитель может быть пробелом) и нормализуют его до `chat-149` в
`VC_RELEASE_TASK`; если обозначения нет, значение остаётся пустым. Пустые
version/commit/task становятся `null` в ответе health.

Web-клиент получает данные во время выполнения через `app:ping`: версия не
запекается в Vite-бандл и не берётся из `package.json`. При известной версии футер
показывает `v<version>` в правом нижнем углу; нативная подсказка и доступное имя
включают локальные дату и время выпуска, а также имеющиеся коммит и задачу. Если
версия неизвестна, футер версии не рендерится; строка задачи также полностью
пропускается, когда определить её не удалось. Реализация находится в
`packages/ui/src/App.tsx`, граничные случаи закреплены в соседнем DOM-тесте.

## Прод мог обновиться и без рана: сначала проверь, потом пересобирай

Карточка «Пересборка прода» — след факта («в ране N пересборки не было»), а не
состояния прода. Если прод к моменту рана по карточке уже обновили — из чат-сессии
или внешним сеансом-финишером, — автоматика её не снимает: `ensureProdRebuildTask`
держит карточку открытой, пока её не увезут в done руками. Поэтому ран по ней
начинают с проверки, а не с пересборки: повторная сборка того же дерева ничего не
меняет, зато даёт лишний рестарт контейнера, а рестарт роняет очередные раны.

В образе нет `.git`, поэтому «какой коммит на проде» выясняют сравнением дерева
контейнера с ревизией:

```bash
# дешёвый маркер ревизии — любой файл, который правился в интересующем коммите
docker exec voiceaichat-voicechat-1 cat /app/docs/kb/ui.md > /tmp/prod-ui.md
git show <sha>:docs/kb/ui.md | cmp - /tmp/prod-ui.md

# серверный код целиком (сортировать обязательно, см. ниже)
docker exec voiceaichat-voicechat-1 sh -lc \
  'cd /app && find apps/server/src packages/shared/src scripts -type f -name "*.ts" | xargs sha256sum' | sort

# правка клиента: packages/ui/src в образе нет, есть только собранный бандл
docker exec voiceaichat-voicechat-1 grep -c keepActiveListed /app/apps/web/dist/assets/index-*.js
```

Имена свойств объектов минификатор сохраняет, так что грепом по
`apps/web/dist/assets/index-*.js` видно и клиентскую правку. Списки `sha256sum`
перед диффом надо сортировать: `find` в контейнере и на хосте выдаёт файлы в разном
порядке (разная локаль), и без `sort` дифф показывает расхождение там, где его нет.
Дата сборки образа (`docker images voicechat`) отвечает только «когда», но не «что»:
прод-каталог — заодно рабочая копия чат-сессий, поэтому образ мог быть собран и из
грязного дерева.

Полное сравнение `sha256sum` нужно именно при подозрении на грязное дерево. В
обычном случае отставание считают лестницей от дешёвого к дорогому: `git status` и
`git rev-list --count HEAD..origin/main` в `$PROD` (сколько коммитов не
доехало и нет ли встречных), затем сверка времени создания образов с временем
коммита `HEAD` — если образы моложе коммита на минуты, они собраны именно с этой
вершины, — и только потом один файл-маркер из ожидаемого коммита (`docker exec …
ls /app/scripts/ci-usage-report.mjs`). Лестницы хватает и на главный вопрос
карточки: в ней обычно перечислен десяток задач, а отстают одна-две — те, чьи
коммиты лежат в `HEAD..origin/main`, остальные уже предки прод-вершины.

Третий способ пересобрать, помимо боевого шага и двухфазного из рана, — вынести
пересборку из рана вообще: внешний сеанс (`setsid`) опрашивает раны проекта, ждёт,
пока не останется ни одного `queued|running|awaiting_input`, и только тогда делает
`pull --ff-only → docker compose build → up -d` с секундной паузой. Задержку угадывать
не нужно, и пачка ранов не рвётся на середине; цена — результат виден только в логе
сеанса, в ленте рана его нет.

**Кастомный домен публикаций Make (roadmap-4 п.33, ⏸).** Публикации живут на `/p/<token>/` и `/s/<slug>/` того же хоста. Свой домен на проект требует wildcard-DNS (`*.make.<домен>` → прод) и TLS-сертификата на wildcard в Caddy (`tls` с DNS-челленджем) плюс маршрут, который по `Host` подставляет slug; ни DNS-зоны, ни DNS-провайдера в окружении нет, поэтому пункт отложен. Когда появятся — точка входа: `servePublic` в `apps/server/src/routes/make.ts` (разрешение slug → token через `.published/slug-<slug>.json`).

**Почта для регистрации.** `docker-compose.yml` пробрасывает их из `.env` рядом с
compose — то есть из `$PROD` (`VC_REPO_DIR`, см. выше), а **не** из корня данных. Прод-контейнеру нужны `VC_SMTP_URL=smtps://user:pass@smtp.example.com:465` (или `smtp://…:587` со STARTTLS), `VC_MAIL_FROM='sislexa <no-reply@example.com>'`, `VC_PUBLIC_URL=https://…` — задаются в `docker-compose`/env прод-сервера; без них регистрация работает, но ссылки подтверждения видны только в логе сервера (`docker compose logs server | grep 'mail ('`).

## Почта на проде (настроено 29.08.2026)

Прод-`.env` (`$PROD/.env`, то есть `VC_REPO_DIR`) получил три переменные:
`VC_SMTP_URL=smtps://<логин>:<пароль-приложения>@smtp.yandex.ru:465`,
`VC_MAIL_FROM=ChatAI <логин>`, `VC_PUBLIC_URL=https://89.125.68.35`. Рядом
лежит резервная копия `.env.bak-<дата>`. **Переменные начинают действовать только
после пересоздания контейнера** — то есть на ближайшем `voicechat-deploy`; до
этого письма по-прежнему уходят в лог.

Публичный origin отдаёт Caddy (`voiceaichat-caddy-1`) — `https://89.125.68.35`.
`VC_PUBLIC_URL` обязан точно совпадать с актуальным production origin: сервер
использует его при формировании внешних ссылок, включая
`https://89.125.68.35/#/verify/<token>`. Если переменная не задана, `baseUrl(req)`
может собрать адрес из `X-Forwarded-Proto`/`X-Forwarded-Host`, но явное значение
не даёт ссылкам зависеть от конфигурации прокси.

### Что проверено живьём про Яндекс

- **Обычный пароль аккаунта SMTP не принимает:** `AUTH` отвечает
  `535 5.7.8 Invalid user or password`. Нужен **пароль приложения**
  (`id.yandex.ru → Безопасность → Пароли приложений → Почта`) — 16 строчных букв.
  Проверять пару логин/пароль надо локально (`smtplib.SMTP_SSL` + `login` или наш
  `createMailer`), а не правкой прод-`.env`: отказ виден за секунду и не требует
  перезапуска контейнера.
- **Наш собственный SMTP-клиент проходит реальный путь до Яндекса** — письмо
  доставлено через `createMailer` → `sendSmtp` (ветка `secure` для порта 465).
- **Сквозной путь приложения тоже проверен:** временный сервер на своём порту с
  этими переменными отдал `POST /api/projects/:id/invitations` → `mailed: true`,
  письмо ушло на реальный адрес.
- **Экранировать `@` в логине не нужно.** `new URL('smtps://user@ya.ru:pw@host')`
  берёт делимитером **последний** `@`, поэтому и `sislex@ya.ru`, и
  `sislex%40ya.ru` разбираются одинаково (`mailer.ts` затем зовёт
  `decodeURIComponent`). `VC_MAIL_FROM` обязан совпадать с адресом авторизации,
  иначе Яндекс отклонит `MAIL FROM`.

### Диагностика сетевого таймаута SMTP (03.09.2026)

Безопасная проверка из production-контейнера показала DNS-ответы IPv4 и IPv6:
IPv6 завершается `ENETUNREACH`, а IPv4 к `smtp.yandex.ru:465` — таймаутом до TLS
handshake. Тот же IPv4-таймаут воспроизводится с самого хоста, поэтому причина не
в Docker bridge/NAT, SMTP-клиенте, TLS или реквизитах. Локальный firewall разрешает
исходящий трафик; подключения к SMTP других провайдеров на 465 и к Яндексу на 587
также таймаутятся, тогда как обычный HTTPS к Яндексу доступен. Совокупность этих
признаков подтверждает фильтрацию почтовых портов выше уровня production-хоста.
До снятия внешнего egress-фильтра проверка AUTH и доставки с этого хоста
невозможна; секретные URL и реквизиты для такой диагностики выводить не нужно.

### Ручной `voicechat-deploy` стирает версию в health

`version` в `/api/health` берётся из `VC_RELEASE_VERSION`, которую передаёт
Release Center. Запуск скрипта руками без неё проходит успешно, но прод начинает
отдавать `version: null` — метаданные релиза в логе при этом честно пишутся как
`version=нет … source=none`. Поэтому ручной проход задавай явно:

```bash
VC_RELEASE_VERSION=<текущая версия> VC_RELEASE_VERSION_SOURCE=explicit voicechat-deploy
```

Версию перед этим смотри в health: перевыкладывается **тот же** коммит, так что
метка остаётся честной. Проверено 29.08.2026 — первый проход без переменной дал
`version: null`, повторный с ней вернул `0.1.184`.

## Браузерный раннер в docker compose

Сервис `browser-runner` — изолированный Chromium для Playwright Reader и этапа
автотестов. До 29.08.2026 его в `docker-compose.yml` не было вовсе: на проде
браузера не существовало, сервер отвечал 501, а панель показывала «изолированный
Chromium недоступен».

Что важно в его описании:

- **Своя база образа.** Цель `browser-runner-runtime` собирается из
  `mcr.microsoft.com/playwright:vX.Y.Z-noble`, а не из общего `runtime-base`:
  Chromium тянет десятки системных библиотек, и класть их в общий образ ради
  одного сервиса значит раздуть все остальные.
- **Пользователь берётся готовый — `pwuser` из образа Playwright.** Свой заводить
  нельзя: образ основан на Ubuntu 24.04, где uid 1000 занят штатным `ubuntu`
  (`ubuntu:x:1000`, `pwuser:x:1001`).
- **Общий `docker-entrypoint.sh` этому образу не подходит.** Он сбрасывает
  привилегии через `gosu`, а `gosu` ставится в `runtime-base` пакетом apt — в
  образе Playwright его нет. Поэтому здесь `USER pwuser` и обычный `CMD`, а
  `chown /data` делается в сборке **до** `VOLUME`: именованный том при первом
  создании наследует владельца каталога из образа.
- **Версия пакета `playwright` закреплена точно и равна тегу образа.** Это не
  пожелание, а условие работоспособности: образ приносит сборку браузера под
  свою версию, и пакет с диапазоном разъезжается — ищет
  `chromium_headless_shell-1234`, когда в образе лежит `-1181`. Держит
  `apps/browser-runner/src/imageVersion.test.ts`.
- **`shm_size: 1gb`.** Chromium падает при нехватке разделяемой памяти, а
  дефолт Docker — 64 МБ. Это самая частая причина «браузер стартовал и умер».
- **Порт 8792**, наружу не публикуется: ходит к нему только сервер по внутренней
  сети compose. У `stt-runner` и `tts-runner` внутри свои 8791 — конфликта нет,
  у каждого контейнера своё пространство портов.
- **Сервер знает адрес** через `VC_BROWSER_RUNNER_URL: http://browser-runner:8792`
  и `VC_BROWSER_RUNNER_TOKEN`; без них `config.ts` оставляет раннер
  ненастроенным и роуты `/api/browser/*` отвечают 501.
- Health — `GET /v1/health` **с bearer-токеном**: у раннера все `/v1/*` закрыты
  авторизацией, поэтому healthcheck передаёт токен, как у automation-runner.
  Проверка настоящая: ищет исполняемый файл браузера и один раз запускает его,
  успех кэширует, при сбое отвечает 503 с причиной. Раньше health возвращал
  литералы `present: true, launch.ok: true` — контейнер с неработающим Chromium
  считался здоровым.

### Доверие сертификату собственного стенда

Наш https стоит за Caddy с его **внутренним** центром сертификации: цепочка
корректна и `SAN` совпадает (`IP Address:89.125.68.35`), но корень
`CN=Caddy Local Authority - … Root` не входит ни в один публичный список
доверия. Отсюда `unable to get local issuer certificate` (curl 60) и
`net::ERR_CERT_AUTHORITY_INVALID` в Chromium: **изолированный Chromium не мог
открыть собственный сайт проекта**.

Чинится доверием, а не отключением проверки. `ignoreHTTPSErrors` у Playwright
контекстный — он выключил бы проверку сразу для всех адресов, и раннер перестал
бы отличать наш стенд от подменённого узла.

- **Передаётся значением: `VC_BROWSER_EXTRA_CA_B64`** — корневой сертификат в
  base64. Монтировать том Caddy нельзя: весь его каталог `pki` имеет режим
  `drwx------` под root, потому что **рядом с корнем лежит приватный ключ
  центра**. Раннер работает под `pwuser` и файл не прочитает (`EACCES`), а
  сделать каталог доступным значило бы отдать контейнеру ключ CA. Сам корневой
  сертификат публичен, и держать его в `.env` безопасно.
- base64, а не PEM как есть: многострочное значение с переводами строк ломается
  и в `.env`, и в подстановке compose, и в шелле — по-разному на каждом этапе.
  Есть ещё `VC_BROWSER_EXTRA_CA_PEM` и `VC_BROWSER_EXTRA_CA_FILE` для стендов,
  где файл действительно читаем.
- Значение для прода снимается так:
  `docker exec voiceaichat-caddy-1 cat /data/caddy/pki/authorities/local/root.crt | base64 -w0`
- Chromium на Linux берёт пользовательские корни из базы NSS
  (`$HOME/.pki/nssdb`), поэтому в образе стоит `libnss3-tools`, а раннер при
  старте добавляет сертификат через `certutil -A -t "C,,"`.
- Сертификат читается **один раз при старте**, поэтому после правки `.env`
  нужен `docker compose up -d browser-runner`. Пустое значение — не ошибка:
  раннер пишет предупреждение и поднимается без дополнительного доверия.
- Корень Caddy живёт до 2036 года, но при смене машины или сбросе тома `vc-caddy`
  он выпускается заново — значение в `.env` придётся снять заново.
- Проверено обеими сторонами: с CA переход на `https://89.125.68.35/` даёт
  страницу с заголовком «Голос·Чат», без CA — `ERR_CERT_AUTHORITY_INVALID`, а
  внешние сайты с публичными CA открываются в обоих случаях. То есть проверка
  сертификатов осталась включённой.

Node-сторона (сервер) в этот запрет не упирается: к стенду он ходит не напрямую,
а туннелем агента. Если понадобится — у Node для этого есть `NODE_EXTRA_CA_CERTS`.

### Собственный сайт: контейнер не достаёт до публичного IP своего хоста

Сертификатом дело не кончилось. После доверия CA переход на `https://89.125.68.35/`
стал давать **таймаут**, и замер из контейнера объяснил почему:

| цель из контейнера | результат |
|---|---|
| `89.125.68.35:443` и `:8787` | timeout |
| `caddy:443`, `voicechat:8787` (имена сервисов) | ok |
| `example.com:443` | ok |

С самого хоста сайт отвечает `200`. Причина — ufw: в нём разрешены только 3001,
3002 и OpenSSH. Снаружи сайт работает потому, что Docker публикует порты своими
правилами **в обход** ufw, а трафик «контейнер → IP собственного хоста» идёт
через `INPUT`, где ufw его и режет.

Правило firewall мы не меняем — это системная настройка хоста. Вместо этого у
раннера есть **алиасы адресов**: `VC_BROWSER_HOST_ALIASES` со списком пар
`внешний host:port=внутренний host:port`, например
`89.125.68.35:8787=voicechat:8787,89.125.68.35:443=caddy:443`.

- Подмена происходит **после** проверки исходного адреса, поэтому SSRF-гейт на
  месте: во внутреннюю сеть пускает оператор списком, а не пользователь адресом.
- Цели алиасов — единственные внутренние адреса, которым раннер доверяет; они
  же доступны и напрямую (это то же самое место, названное оператором).
- Проверено: `10.0.0.1`, `127.0.0.1:8787` и имя чужого контейнера по-прежнему
  отклоняются (`private network targets are blocked` / `ERR_BLOCKED_BY_CLIENT`).

**Публичный адрес в Caddyfile — переменная `VC_PUBLIC_HOST`, а не литерал.**
Адрес уже менялся при переезде (45.135.182.251 → 89.125.68.35), и файл остался
со старым IP; прод работал только потому, что действующая конфигурация была
загружена **мимо файла** (контейнер Caddy был смонтирован с
`/root/voicechat-new-Caddyfile`, файла вне репозитория, и с тех пор не
пересоздавался). Первое же пересоздание подняло бы Caddy со старым адресом и
https перестал бы отвечать. Держит `apps/server/src/infra.caddy.test.ts`.

**На проде был `COMPOSE_FILE`-override, и он всё это время побеждал репозиторий.**
В прод-`.env` строка `COMPOSE_FILE=…/docker-compose.yml:/root/voicechat-new-compose.override.yml`
подменяла один том — Caddyfile на `/root/voicechat-new-Caddyfile`. Так когда-то
обошли смену IP, не трогая репозиторий. Следствие: правки Caddyfile в репозитории
**не доезжали** до прода вовсе, а расхождение никак себя не проявляло. После
параметризации хоста override убран из `COMPOSE_FILE` (файлы оставлены рядом как
резерв, `.env` сохранён в `.env.bak-compose-<дата>`), и Caddy снова читает
конфигурацию из репозитория. Проверяя расхождение конфигурации и поведения,
смотри `COMPOSE_FILE`: `docker compose` молча склеивает файлы.

**Внутреннее имя `https://caddy` со своим сертификатом** — то, что делает наш
https открываемым из браузерного раннера. Дальше — почему без него не работало.

**Для https алиас сам по себе не работает.** Подмена меняет и SNI: Caddy получал имя
`caddy`, которого не знал, и отвечал `ERR_SSL_PROTOCOL_ERROR`. Лечится не
firewall-ом, а тем, что это имя у Caddy теперь **есть**: блок `https://caddy` с
`tls internal` выдаёт сертификат того же локального CA, которому раннер уже
доверяет. После этого алиас `89.125.68.35:443=caddy:443` работает.

Проверено на проде 0.1.192: `http://89.125.68.35:8787/`, `/#/login` и
`/api/health` открываются, текст читается селектором, снимок снимается.

### Грабли, на которых встал релиз 0.1.189

`docker build --check` **не выполняет шаги** — он разбирает синтаксис. Цель,
собранная поверх чужого базового образа, с ним проходит проверку и падает на
проде. У этой цели так вскрылись три дефекта подряд, и каждый следующий был
виден только после исправления предыдущего:

1. `useradd -m -u 1000 node` → `useradd: UID 1000 is not unique` — сборка;
2. `gosu` из общего entrypoint отсутствует в образе — упал бы старт контейнера;
3. `playwright: ^1.54.2` установился как 1.62.1 → «Executable doesn't exist» —
   упала бы первая сессия, причём health рапортовал «ок».

Вывод для новых целей: недостаточно `--check`. Нужны настоящая сборка, запуск
контейнера и один осмысленный запрос к сервису.

Первая сборка тянет образ Playwright (~2 ГБ) — на проде стоит следить за местом:
инцидент с переполнением диска уже был (на 29.08.2026 свободно 8.4 ГБ из 59).

## Independent tool source releases

The tool repositories provide `npm ci`, `npm run gate`, and a Dockerfile whose
final `api` target runs the standalone API. `--target frontend` serves the
versioned UI manifest and immutable assets. Supply `APPLICATION_VERSION` and
`APPLICATION_COMMIT` from that repository's release, not from the host release.
All dependency endpoints and secrets remain runtime configuration. API health
works before Core is reachable; authenticated operations still require Core and,
for browser actions, the configured Reader/browser runner services.

The host's `application-build.mjs` includes only reachable locked vendor archives
in isolated build contexts. It rejects paths outside `vendor/`, directory archives
and symlinks. The host frontend builder preserves each adapter's upstream version
and commit rather than relabeling panels with the Chat release. Production changes
continue through the installed `voicechat-deploy` command and preserve operator
Compose overrides, especially external LLM relays.

`deploy/tools.lock.json` records the exact source revisions consumed by the host.
To build from those repositories, append `deploy/compose.tools.yml` to the
existing `COMPOSE_FILE` chain and set `SISLEXA_MAKE_SOURCE`,
`SISLEXA_PLAYWRIGHT_READER_SOURCE` and `SISLEXA_WEB_READER_SOURCE` to clean source
snapshots at those revisions. This override starts the standalone Reader and
three frontend servers, while preserving API service names, Make data mounts,
browser runner settings and the existing LLM relay override. It requires Compose
support for `!reset` to clear the optional Reader profile. UI asset volumes retain
hashed assets for already open tabs. The standard deploy command remains the
only production container replacement entrypoint.

At the first cutover, seed each frontend asset volume from the previous core
image's `packages/<tool>-app/dist`, excluding `manifest.json`. Preserve identical
hashed files and reject a same-name/different-content collision; make the cache
writable by the image's Node user. This retains assets for open tabs while the
active manifest continues to come from the new image. Later releases reuse the
same asset volume normally. Verify old entry URLs as well as new manifest SRI.

## Managed component installation

`SISLEXA_COMPONENT_CONFIG` enables release-owned dependency requirements and
provider-issued component grants. Core's contract is
`apps/server/component-contract.json`; each independently released tool owns its
corresponding contract. `deploy/components/*.example.json` contains installation
settings. Exact implementation/API ranges and required scopes live in release
contracts; installation JSON can select origins and credentials but cannot lower
these requirements. Configured Core tool dependencies select remote mode and
replace their legacy endpoint variables. A remote tool missing from managed config
is a startup error. No configuration preserves the legacy migration mode.

Initialize a **new** private directory from the pinned host checkout:

```sh
npm run components:init -- --directory /private/sislexa-components \
  --environment development --core-url http://127.0.0.1:8799 \
  --make-url http://127.0.0.1:8788 \
  --playwright-reader-url http://127.0.0.1:8797 \
  --web-reader-url http://127.0.0.1:8795
```

For containers, pass `--container true`; generated runtime paths then use
`/run/sislexa`. Set `SISLEXA_COMPONENTS_DIR` to the private host directory and append
`deploy/compose.components.yml` **after** the existing operator and tool overrides.
Run provider token commands as the service OS user (for Core Docker exec, pass
`--user 1000`; its root entrypoint otherwise makes exec default to root).
Assign the generated files to each service's OS user before starting containers
(the current images use UID 1000). Registry directories and outgoing token files
are private (0700/0600). Each service mounts only its own registry, config and
read-only outgoing directory. These mounts are separate from shared workshop data.
Do not remove existing production overrides or rerun the production installer.

Initialization now creates fifteen distinct credentials across nine providers,
including Identity verification for Billing and Billing reserve/execute grants for
Core. Each consumer receives only its declared provider scopes. Existing installation directories are rejected. The default credential
lifetime is 30 days (`--ttl` is bounded by each provider's configured policy).
Renew installed credentials before expiry with `npm run components:rotate --
--directory /private/sislexa-components --days 7`. Dry-run is the default;
add `--apply` to publish replacements. Run as the common registry/file owner
(UID 1000 in the production installation), with Node 22 and the checkout's
installed dependencies. The command opens each installed provider registry,
matches the outgoing credential by digest (including expired, never revoked
credentials), retains its scopes and issues the maximum TTL allowed by the
current grant. It verifies authorization before and after an atomic rename,
preserves UID/GID/mode, syncs the file and directory, and only then revokes the
old grant. A failed pre-publication check revokes the unused replacement; a
post-publication failure retains both grants for recovery. Revoked or mismatched
credentials fail closed and require operator investigation, not automatic renewal.
The private `.rotation-lock` directory excludes concurrent rotations. After a
killed process, verify no rotation is running before removing a stale lock.
The CLI prints only provider/consumer IDs, expiry and actions; never secrets.

`deploy/voicechat-component-rotation.timer` runs daily at 03:30 UTC (up to five minutes of
jitter, missed runs caught after boot) because a renewal restarts the affected consumers. Its
service runs `scripts/prod/component-rotation.sh` as root: the production host has no Node on
systemd's PATH, the release checkout lives under `/root` without dependencies, and the
installation mixes directories with symlinks into an older components directory, which
`scripts/component-rotation.mjs` rejects. The shell rotation therefore works through the running
containers: it maps each container to its application by the `/run/sislexa/config.json` mount,
lists the provider registry as the registry owner, and for every consumer whose newest active
token from that provider expires within `--days` (7) it issues a replacement inside the provider
container into `/run/sislexa/provider` (outgoing mounts are read-only), moves it into the
consumer's outgoing file with the original owner and mode (previous file kept as `.previous`),
and restarts the renewed consumers. `--dry-run` lists pairs; `--pair consumer->provider` limits a
run (quote it: `>` is a shell redirect). Token values are never printed; a host lock excludes
concurrent runs. A successful `voicechat-deploy` installs/enables the timer when
`SISLEXA_COMPONENTS_DIR` is configured; root can also run `bash scripts/prod/component-rotation.sh
--install` from a verified release checkout. Inspect
`systemctl list-timers voicechat-component-rotation.timer` and
`journalctl -u voicechat-component-rotation.service`.

After health, readiness, expected commit (when supplied) and delivery authority
checks, `scripts/prod/deploy.sh` installs `$REPO/scripts/operator/prod-ops.sh`
with mode 0755 as `/usr/local/lib/voicechat/prod-ops.sh.new` and renames it to
`prod-ops.sh` in the same directory. This happens even without
`SISLEXA_COMPONENTS_DIR`. The controlled deployment test in
`scripts/affected-check.test.mjs` replaces an old helper and runs `disk`
from the isolated installation.

On 2026-11-19 every token issued on 2026-10-20 expired because the previous hourly service, run
as UID 1000, could not enter the checkout under `/root`; the model API answered
`503 accounting_unavailable` until all pairs were renewed by hand (new expiry 2026-12-19).

`GET /v1/ready` reports `nearestExpiresAt` and each dependency's
`expiresAt` plus `warning: "component_token_expiring"` at seven days or less.
Monitor this warning and failed rotation service runs. Rotation JSON also emits
that warning for credentials found inside the seven-day window. Readiness stays
200 for valid expiring grants and becomes 503 on dependency failure. Expiry is
learned from successful authorize responses; a cold start with an already expired
grant reports a failed dependency with null expiry. A known expiry is retained
during a failure only while the credential digest is unchanged.
Core skips local administrator bootstrap when managed Identity is configured:
an expired Identity grant leaves the process and liveness endpoint running,
while readiness and Identity-dependent requests return 503. Replacing the outgoing
file restores readiness without restarting Core.

Provider-local `components:token`/tool `token` commands remain available for
manual issue/list/revoke. Grant-policy edits require a provider restart;
revocation takes effect immediately for RPC requests. The former manual-only
procedure in historical deployment reports is superseded by this timer workflow;
the tests cover all 18 grants, including Core→Identity and Billing→Identity,
and expired-token recovery.

Billing 1.0.0 is an independently pinned service in `deploy/tools.lock.json` and
the application catalog. Append `deploy/compose.billing.yml` after the Identity
override, set the immutable Billing source/commit variables, and prepare its
private provider/outgoing directories. Identity must be at least 1.2.0 to supply
stable user IDs. The default internal port is 8800. `vc-billing-data` contains the
financial ledger and must be backed up consistently with reconciliation evidence;
it is not disposable cache. Existing installations must add the two new grants
without replacing existing registries or session secrets. Published component
versions alone do not prove that production has been upgraded; the production
verification sections record the actual deployment baseline.

Analytics 1.2.0 is a separate service on port 8801. Append
`deploy/compose.analytics.yml` after Identity and Billing. Its installation grants
Core `analytics.activity` and `analytics.report`, consumes `identity.verify`, and
consumes `billing.report`; every grant uses a distinct provider-owned token.
`vc-analytics-data` stores replay keys and activity intervals and must be included
in retention-aware backups. The default image is pinned to the owner commit, and
Core's managed dependency requires Analytics 1.2.x so the browser transport and
server routes share the same owner contract.

The canonical deploy script supplies the full source SHA, release version and
release-owned API/data versions to the Core Docker build. Bare Node development
must likewise provide truthful `VC_APPLICATION_VERSION`,
`VC_APPLICATION_API_VERSION`, `VC_APPLICATION_DATA_VERSION` and the full
`VC_APPLICATION_COMMIT` when another component depends on it; unidentified builds
are rejected. Independently built tool images carry their own metadata.

`GET /v1/component` is static metadata. Authenticated
`POST /v1/component/authorize` verifies requested scopes and returns the consumer,
provider, environment and expiry. Neither endpoint recursively checks dependencies,
so Core/Make can start in either order. `GET /v1/ready` returns 503 for incompatible,
unavailable or unauthorized dependencies, identifying only safe application IDs.
Outgoing RPC and public proxy requests verify dependency metadata and grants;
RPC supplies that provider's credential, while public proxies preserve user
credentials. Successful compatibility checks cache for up to five seconds.
Provider RPC still checks current token revocation, expiry and exact scopes on
every request. The HTTP client never follows RPC redirects or forwards a service
credential to another origin.

Browser Runner and external LLM runner retain their existing credential mechanisms.
Core's current sample managed config permits legacy credentials only for identity
forwarding; Image Studio joins the managed grants during the Voice/Image extraction.
The shared legacy token cannot call migrated tool RPC and is removed from managed
tool containers by the component override. Remote legacy Kanban/administration need explicit
migration settings before enabling managed mode. Component grants are not user
identity delegation or authoritative billing. Existing shared data volumes also
remain a separate, broader trust boundary.

The canonical `voicechat-deploy` success condition also runs
`scripts/component-readiness.mjs` inside Core after basic health succeeds. Managed
installations require readiness of Core and each configured tool, covering both
directions of their grants; a static healthy process cannot mask an expired or
misconfigured dependency. Legacy installations retain their basic health check.

The root Docker context excludes real `.env`/`.env.*` files and local test/build
output; public `.env.example`/`.env.sample` templates remain available. A real
Docker context-export check verified the exclusion. Production installation
credentials must enter through runtime environment or private mounts, never
through `COPY . .` into an image. Core does not load the checkout `.env` itself;
Compose supplies its runtime environment.

On the 8 GB production host, simultaneous rebuilds exhausted memory and swap during
0.1.312 preparation. The build client was cancelled before container replacement;
the existing 0.1.311 Core recovered after automatic restarts. Keep
`export COMPOSE_PARALLEL_LIMIT=1` and `export COMPOSE_BAKE=false` in
`/etc/voicechat/production.env`, with matching Compose settings in the checkout
`.env`. The installed Bake path combined all targets despite `--parallel 1`;
prepare images with one `docker compose --parallel 1 build <service>` call per
service in a sequential loop, using the same release/application metadata,
then replace containers only through `voicechat-deploy`. Monitor memory and free
disk during the build; prune only unused builder cache when needed. Do not remove
application volumes, backups or rollback images to make room. Refresh an old
installed deploy script from the verified release checkout, as ReleaseManager
does, without rerunning the production installer or overwriting operator env.

For 0.1.312, remaining runner images reused `/app` from the verified Core image
(`sislexa-prebuilt-core-app:0.1.312`) after the host ran out of space while making
another full application copy. A temporary Dockerfile replaced only the build
stage with that image; runner runtime stages remained the release Dockerfile's
stages. Preserve the source SHA and image ID when reusing this artifact. This is
an operational build optimization, not a source-code change.

When cache eviction is required after preparation, create a release-specific
Compose override that removes each prepared service's `build` key with
`!reset null`, selects a local immutable image tag and sets `pull_policy: never`.
Pass it only in the environment of the authorized `voicechat-deploy` invocation;
do not append it permanently to the operator's default override chain, which
must remain able to build the next release. The deploy still performs volume
validation, release metadata setup, container replacement and component readiness
checks. Record the resulting image IDs with the release backup.

## Local owner image delivery

Before rendering local image pins, `release-manager-deploy.sh` derives the same
application profiles and modes as the detached launcher through `compose_env.py
applications`. Inactive profiles are omitted from Compose configuration: deriving
profiles only during deployment would leave services such as `browser-runner`
unpinned and allow an obsolete operator override to win. Invalid application
settings stop the wrapper before any Docker invocation.

The in-product release manager has a separate mutable production checkout. Its
default deploy command now verifies the selected branch and full commit before
calling `voicechat-deploy`. The release-manager wrapper replaces the old
`VC_REPO_DIR` prefix in the installed Compose chain with that checkout, pins
each already-running non-Core service to its current image reference after
verifying that reference resolves to the running local image ID, and requires
that only Core is built from the selected checkout. A missing local owner image
stops the release before Compose changes containers. The detached deployment
also receives the expected full commit, so a branch moving during `git pull`
stops before the build. This path does not need a GHCR login. Custom production
deploy commands retain their own image-delivery policy but still receive the
selected SHA and a checkout preflight.

When both the expected full commit and explicit release version are supplied,
the installed launcher pulls with `--no-tags --ff-only` and does not fetch all
historical tags. Release metadata already comes from the verified request;
conflicting old tags must neither block this deployment nor be force-updated.
The clean-checkout and exact-commit checks still run before any Docker effect.
Unpinned or versionless operator deployments retain tag fetching and its errors.

Do not point the in-product release button at an immutable older release
directory: the checkout switched by the manager and the checkout used by
`voicechat-deploy` must be the same. The wrapper enforces this during a release;
the production environment should also name the manager checkout for direct
operator invocations. Keep old immutable release directories as rollback
sources, not as the active `VC_REPO_DIR` for future in-product releases.

After a successful Core health and component-readiness check, the installed
`voicechat-deploy` prunes old immutable Core releases under
`/opt/voicechat/releases`. `VC_KEEP_RELEASES` in `production.env` defaults to
`3` (the newest release and two rollback sources); `0` disables cleanup.
The active checkout, the checkout in `production.env`, `VC_ROLLBACK_REPO_DIR`,
Compose source paths and repositories named by unfinished deploy operations are
always protected, even if this exceeds the retention count. Only matching local
`sislexa-core` or `sislexa-s3-core` image tags are removed with ordinary
`docker image rm`; GHCR images and named volumes are never selected. An image
still used by a container keeps its source directory. The same post-health
step prunes the Docker build cache and dangling images and logs each removal
and the resulting free space. Cleanup failure is logged without changing the
successful deployment result. The pre-build disk-space check remains in place.

Owner images are pruned in the same step (2026-10-01). A tag of
`ghcr.io/sislex/*` or the local `sislexa-kanban` image is removed only when no
kept checkout names it — the remaining release directories, the active and
rollback checkouts, `production.env`'s checkout, every file of the
`COMPOSE_FILE` chain (operator overrides in `/etc/voicechat/*.yml` included)
and the `SISLEXA_*_IMAGE` lines of each kept checkout's `.env` — and no
container, running or stopped, uses it. Only those `.env` lines are read; other
values, tokens included, never enter the plan. Local Kanban images cannot be
pulled again, so a rollback source keeps its Kanban tag. If any old release
directory had to stay (its Core image still in use), owner pruning is skipped
for that run. Owner pruning is opt-in: without `VC_PRUNE_OWNER_IMAGES=1` in
`production.env` the deploy only logs `plan only (VC_PRUNE_OWNER_IMAGES=1 removes):
would remove unused owner image …`; enable it after reviewing that plan once in
`/var/log/voicechat-deploy.log`. `VC_RETENTION_DRY_RUN=1` logs the full plan
(`dry run: would remove …`) without removing directories, images or caches.

Owner repositories run their complete release gates on the assigned local
machines at the exact clean source commits. Build Linux AMD64 images with the
owner Dockerfile's `APPLICATION_VERSION` and `APPLICATION_COMMIT` arguments,
then verify both OCI labels and image IDs. GitHub Actions and GHCR publication
are not part of this delivery path. Transfer each image over authenticated SSH
using `docker save` and `docker load`; verify its architecture, labels and ID on
the production host before selecting it. Keep the source commit, gate log hash,
archive digest, local image ID and loaded image ID together in the release
receipt. A loaded image is only preparation, never evidence that a container was
replaced.

Use a temporary release-specific Compose override to select the verified local
image IDs with `pull_policy: never`, and invoke the installed `voicechat-deploy`
under its existing lock, backup and rollback procedure. Do not edit the
persistent operator Compose chain to hide unavailable registry images. Activate
an independently packaged browser UI only after the compatible Core release is
healthy, and update Desktop distribution through its separate pinned overlay.

Production 0.1.313 (`451cf46c9acd759bcf1aa3ffb54745ea04f70550`) completed through
`voicechat-deploy` at 2026-09-20 03:25:48 UTC. It pins Make 1.1.1 and both Readers
at 1.1.0; all three managed tool containers have empty `VC_INTERNAL_TOKEN`.
The Core image was updated from the verified 0.1.312 image with the new release
source and pinned Make package, followed by frontend builds and native SQLite
loading checks. The resulting image excludes `.env` and reports the full release
SHA. The temporary image-only deployment override is
`/etc/voicechat/prebuilt-0.1.313.yml`; it is not in the permanent Compose chain.
Image IDs and the pre-release database/configuration backup are under
`/var/backups/voicechat/sislexa-managed-final-20260920T030816Z`.

Private installation state remains `/etc/sislexa/components-0312`; this directory
names the initial installation, not the currently deployed release. The seven
initial credentials must be rotated before the earliest expiry,
2026-10-20 02:00:52 UTC. Rotation is currently an operator CLI procedure, not an
automatic timer. Backup verification checked all seven credential files against
the live files and integrity-checked the four initial provider registries.

### Voice and Image Studio release inputs

`deploy/compose.voice-image.yml` adds independently built STT/TTS, Image Studio API
and Image Studio frontend to the existing tool Compose chain. Pin source directories
with SISLEXA_VOICE_SOURCE and SISLEXA_IMAGE_STUDIO_SOURCE using tools.lock.json.
Voice targets are stt/tts; Image Studio targets are api/frontend. Preserve existing
speech model/voice volumes and gallery data. The new frontend stores retained assets
in image-studio-ui-assets, with host manifest/SRI verification unchanged.

Fresh components:init installations now create eleven directional grants for Core,
Make, both Readers, Image Studio, STT and TTS. Existing installations must explicitly
migrate their configs and issue the additional grants before applying the extended
compose.components.yml; do not overwrite an existing provider registry. Image Studio
uses its own image-studio.service credential, and a separate Core-issued grant for
identity.verify/image-studio.core/image-studio.generate. Default installation examples
remove Image Studio's legacy Core scopes. Speech requires read/run/manage permissions.

Component runtime 1.0.1 adds verified credentials for non-fetch transports and an
explicit per-dependency timeout. Image generation and its public proxy use the image
operation timeout, retaining cancellation. Earlier tool source distributions receive
compatible 1.x peer ranges while standalone lockfiles keep their tested runtime.
These distribution-only patches do not require replacing otherwise compatible running
API services. Production deployment remains exclusively through voicechat-deploy.


### Production 0.1.314 verification

Production 0.1.314 (`75633d7ea5d87db42563d425a62fc1d807c216e3`) completed through
installed `voicechat-deploy` at 2026-09-20 06:24:35 UTC. Voice 1.0.0 owns STT/TTS
and the portable browser audio library; Image Studio API/UI runs 1.0.1. Their full
source commits remain pinned in `deploy/tools.lock.json`. Core retains compatibility
adapters. Chat orchestration and authoritative identity remain Core responsibilities.

The operator Compose chain adds `deploy/compose.voice-image.yml` immediately before
`deploy/compose.components.yml`; existing tool and external LLM overrides remain.
Source snapshots are `/opt/sislexa/voice-c308f29f70a9` and
`/opt/sislexa/image-studio-4ca6e99ce0c2`. The active private installation is
`/etc/voicechat/components-0.1.314`, with seven provider registries and eleven distinct
outgoing credentials. Rotate them before 2026-10-20 05:45:10 UTC. Rotation still uses
the operator CLI; no automatic renewal is implied. Old installation state is retained
for rollback. These grants do not replace user authorization or implement new billing.

Database/configuration backups and the thirteen pinned image IDs are under
`/var/backups/voicechat/sislexa-voice-image-20260920T055525Z`. The custom-format PostgreSQL
dump was checked with `pg_restore --list`; all provider registries passed SQLite
integrity checks. The temporary image-only overlay is
`/etc/voicechat/prebuilt-0.1.314.yml`, outside the permanent Compose chain. Core reuses
the verified 0.1.313 image, installs the locked source distributions and rebuilds the
frontends. Native SQLite loading and the exclusion of `.env` were verified.

When invoking a prepared image-only deployment, export **VC_REPO_DIR** as well as
COMPOSE_FILE. Sourcing `production.env` alone does not export every assignment. If
VC_REPO_DIR is missing from the child environment, `voicechat-deploy` reloads the file
and replaces the temporary COMPOSE_FILE override, unexpectedly rebuilding services.
During this rollout that first attempt was stopped before container replacement;
only unused builder cache was removed. The successful invocation exported the loaded
operator environment, appended the temporary overlay, and verified that the exact
resulting Compose configuration had zero build targets and all thirteen expected
image IDs before starting the installed deploy command. Retain this preflight.

Live checks verified readiness for all seven components, full source provenance,
eleven directional grants, 401/403 rejection, immediate revocation, user-session
separation, UI manifest/SRI integrity, and retained Image Studio 0.1.312 assets.
Two temporary accounts verified gallery upload/read/delete, cross-user 404 responses
and cookie CSRF rejection; both accounts and their sessions were removed. Piper
`ru_RU-ruslan-medium` produced a 170772-byte WAV which Whisper `large-v3-turbo`
transcribed exactly. HTTPS certificate verification, the browser login screen with
zero page errors, Web Recorder and a bounded Codex completion also passed.


### Independent Identity deployment

`deploy/compose.identity.yml` adds Identity 1.0.0 from its pinned independent
checkout. Append it to the existing operator Compose chain; preserve the external
LLM relay and reader recovery overlays. Set `SISLEXA_IDENTITY_SOURCE`,
`SISLEXA_IDENTITY_COMMIT`, and the existing PostgreSQL `VC_DB_URL` in the effective
Compose environment. The eight-provider installation has thirteen directional
grants. Identity consumes `identity.core`; Core consumes verify/session/store/event
scopes from Identity. Copy the current `session.secret` into the private Identity
mount without changing its contents, readable only by the runtime user. Preserve
existing user rows and hashes; this release shares the existing database.

Core proxies `/login/`, `/account/` and session requests to Identity. Public request
authentication and WebSocket commands are verified through the component dependency;
Identity failure denies protected requests. A rollout must verify existing-session
continuity, login, session revocation, account assets and provider readiness before
it is considered complete. Use the installed `voicechat-deploy` with the complete
operator environment and verify that any prebuilt overlay removes all build targets.

The Identity catalog entry produces a separate Release Center build context. Its
adapter declares the test/type dependencies used by the upstream server check;
`apps/identity/container.json` supplies native SQLite build tools. The pinned source
archive includes the separately built login/account assets, so runtime startup
does not require the Core UI source.


### Production 0.1.315 verification

Production 0.1.315 (`79d54f397a3e50ae1b459c2b6dd4cea262cd139b`) completed through
installed `voicechat-deploy` at 2026-09-20 11:03:22 UTC. Identity 1.0.0
(`85ee08cdc7e3004a15417a1f86781ec68a0df47b`) runs independently from its published
repository. All fourteen application containers were running; all configured
container healthchecks passed, as did Core health and all eight provider readiness
checks. The installation has thirteen active provider-specific grants.

The first readiness attempt caught a configuration error: the prepared Core
Web Reader dependency used port 8790 instead of the retained production port 8795.
The address was corrected, all existing dependency URLs were compared with the
previous installation, and the canonical deployer recreated Core using a config
revision label in the invocation-only prebuilt overlay. Future installation
preflights must preserve actual dependency URLs, not infer ports from application
names. The final deploy succeeded; readiness was not bypassed.

Private configuration and image rollback references remain under
`/var/backups/voicechat/sislexa-identity-20260920T085145Z`. A production database
backup was restored locally and Identity initialization preserved every user and
session row. A refreshed dump was captured at 10:38 UTC and its archive directory
validated. Component configuration is `/etc/voicechat/components-0.1.315`;
the exact prior session signing secret and PostgreSQL connection were retained.
The invocation-only `/etc/voicechat/prebuilt-0.1.315.yml` selected fourteen verified
images with zero build targets, while preserving operator networks, mounts,
external LLM settings and reader recovery configuration.

Live checks passed existing-session continuity, existing-password login, Core and
Identity agreement, cookie CSRF, HTTP/WebSocket logout revocation, and rejection
of a component grant as a user session. Mobile HTTPS login, account aggregation
and device-session UI passed without page errors. Provider metadata, scopes,
revocation, versioned frontend integrity and every tool-to-Core callback were
verified. Image Studio upload/read/delete and cross-user isolation passed;
retained Image Studio 0.1.312 assets and Web Recorder remained available. Piper
produced a valid WAV and Whisper large-v3-turbo recognized the fixture phrase;
the external Codex relay completed a bounded response. Temporary user accounts,
sessions and credential files were removed after verification.


### Local Image Studio using production Core

The local API can use production Core/Identity through a loopback-only SSH
forward without changing production routing. This workstation's private launcher
is `~/.config/sislexa/image-studio-production/start.sh`: API port 18896, tunnel
port 18787, local gallery data below that private configuration directory. The
existing process on 8796 was retained. The provider grant is a separate seven-day
Core token for consumer `image-studio`, with only identity verification, Image
Studio Core RPC and generation scopes; the active production service token was
not copied or replaced. `grant.json` records expiry and revocation ID privately.
The configuration environment is `production` because that is the remote authority.
The private `tunnel.sh` supervises SSH and reconnects after sleep or network loss.
A live API process alone does not imply that its remote dependency is reachable;
check `/v1/ready`. Forced termination of the owned SSH child recovered automatically
and restored Core readiness. The launcher selects the released 1.0.5 source checkout.

`/v1/ready` returned 200 with Core ready. Anonymous gallery access returned 401,
a valid production session reached the inaccessible-conversation 404, and a
foreign tenant hint returned 403. Root `/` returning 404 is expected for this
API-only process. API clients still supply the production user's credential.
Gallery files stay local, while conversation metadata and model execution use
production. See the Image Studio repository's operations guide for generic setup.

The separate browser entry is http://127.0.0.1:18897/, started by private
`start-ui.sh` in the same configuration directory. Its source is owned by
`sislex/image-studio`, `apps/studio-web`, currently in the isolated local
`sislexa-image-studio-web` checkout. This application renders only Image Studio
and gallery controls, bundles its own runtime, and uses Identity's `/login/`
page. Identity's `/account/` completion redirect returns to the studio. The local
gateway serves its own assets, forwards image requests to 18896 and session /
gallery-metadata requests to 18787, and rejects unrelated API/internal/WS routes.
No Core chat shell is loaded. Cookies and CSRF retain user attribution; component
credentials remain in the API configuration. A production Identity sign-in, local
upload/read, logout and mobile layout were verified in a real browser. No paid
image generation was run. `npm run studio` builds/serves the standalone UI;
`npm run dev:studio` enables hot reload with explicit dependency origins.

### Production 0.1.316 verification

Production 0.1.316 (`9cb7e7ac56ea0043d14df7627d697f29b374552f`) completed through
installed `voicechat-deploy` at 2026-09-20 13:46:21 UTC. Identity 1.1.1
(`b1fddb949e02fc90fc479f559772136a1cdfd47b`) owns the personal tenant and tariff
migration. Both canonical Core gates passed with all 807 browser checks each;
independent application gates also passed before publication. Exact component
versions and source commits are retained in `deploy/tools.lock.json`.

The existing `/etc/voicechat/components-0.1.315` installation and thirteen grants
remain active. Dependency URLs, including Web Reader port 8795, PostgreSQL settings
and the session signing secret were preserved. Immutable sources are under
`/opt/sislexa/tenant-releases/<repository>/<commit>`. The invocation-only
`/etc/voicechat/prebuilt-0.1.316.yml` selected fourteen verified images with zero
build targets. Core image `sislexa-prebuilt-core-app:0.1.316` has image ID
`sha256:4515d1a8bc5b7415f64369e667c50b28e3eabdd7a4498fb1d83623af50c6d1a7`;
its native SQLite loading, source provenance and rebuilt frontend integrity were
checked before deployment. The deploy command launches work in the background;
completion was verified from the successful terminal entry in the deploy log,
not merely the launcher exit code.

Private configuration and image rollback references are under
`/var/backups/voicechat/sislexa-identity-20260920T123042Z`. The fresh 382035955-byte
PostgreSQL dump was streamed to the private operator backup directory
`PhpstormProjects/.sislexa-backups/tenant-20260920T123042Z` and its archive directory
validated. A local restore of production user/session tables retained identical
rows after migration. The four new tenant/tariff tables are additive; reverting
application images must not overwrite subsequent user activity with the old dump.

All fourteen application containers were running, every configured healthcheck
passed, and all eight providers were ready. A session issued before the upgrade
remained valid. Every existing user has exactly one personal tenant, owner
membership and tariff assignment; new accounts create these atomically. Live
checks passed foreign-tenant rejection, admin-only tariff mutation, cookie CSRF,
optimistic revision conflicts, immediate capability enforcement through all four
tool APIs, stale WebSocket closure and admin recovery from an empty tariff.
Changing tariffs preserved the system role. HTTPS mobile login, account display,
tariff editing and assignment passed without page errors or horizontal overflow.
Temporary accounts, sessions, tenants, test tariff and credential files were removed;
final database cardinality and cleanup checks passed.

Provider metadata/scopes, immediate grant revocation, frontend SRI, tool-to-Core
callbacks and the external LLM/Browser Runner health checks passed. Piper produced
a valid 179476-byte WAV and Whisper `large-v3-turbo` recognized the fixture phrase.
After deployment, unused builder cache was removed while retaining runtime and
rollback images and all volumes. Free root filesystem space was approximately
1.2 GiB; capacity expansion remains an operational follow-up before another large
image build.

### Production 0.1.317 verification

Production 0.1.317 (`747c8632478977878b6028939f869d9b68d6c5e9`, PR #217)
completed through installed `voicechat-deploy` at 2026-09-21 11:06:10 UTC.
Identity 1.2.0, Billing 1.0.0, SDK 1.0.0 and Image Studio 1.0.5 are pinned to
their independent releases. The canonical fast and pre-PR gates passed, including
2,387 Core tests and all 807 browser tests. Fifteen application containers match
the prepared image IDs, all configured healthchecks pass, and Core plus its
eight dependencies report ready.

The fresh backup is `/var/backups/voicechat/sislexa-billing-20260921T103534Z`
with the PostgreSQL dump and retained verification logs in the workstation's
private `.sislexa-backups/billing-20260921T103534Z` directory. Full restore and
Identity migration preserved users, sessions, tenants and tariff rows byte-for-byte;
stable IDs survived repeated initialization. Provider registries were backed up
through SQLite's backup API. Existing registry entries, session signing material
and dependency URLs were preserved. New grants allow Billing to verify users with Identity, and Core to reserve
and claim execution through Billing.

`/etc/voicechat/prebuilt-0.1.317.yml` is the invocation-only overlay selecting
fifteen immutable application images without build targets. The backup retains
`rollback-0.1.316.yml` and fourteen prior images; its Compose resolution was
verified, but an actual rollback was not executed. Rollback retains the Billing
ledger and additive stable-ID table. The runner admission endpoint paused new
model work while existing requests finished; both runners returned to their
previous non-draining state immediately after deployment readiness.

Live acceptance preserved a pre-release user session and verified stable user/tenant
identity across Core, Identity and Billing. Tests covered tenant isolation,
component/user token separation, admin-only policy changes, cookie CSRF, revision
conflicts, budget rejection, a single execution claim, settlement replay and final
balance. Provider scopes, immediate revocation, actual tool-to-Core RPC, frontend
SRI and external LLM/Browser Runner health passed. HTTPS browser login/account,
image upload/read and full-size viewing passed with zero page errors. The separate
local studio on 18897 also passed production login, gallery creation, local upload,
viewer, logout and mobile layout. Release-created users, galleries, ledger rows
and private probe credentials were removed afterwards.

This release does not yet meter real model executions through Billing. No paid
model/image generation or real payment was submitted during these checks.

### Production 0.1.318 verification

Core 0.1.318 (`bbada2df126bbd26e1c06feb1373b59c6efcda9b`, PR #219) completed
through installed `voicechat-deploy` at 2026-09-21 18:41:57 UTC. Core image ID is
`sha256:ec1950487611d741b5d22b4cebae62bc0aeed670813ecf6ae15b49d1540a2b71`.
SDK 1.1.0 and Billing 1.1.1 are pinned by immutable upstream archives. Billing
image ID is `sha256:8fc4a530b2849f5d789b32e126b25c3437aaf668954ac0136230f529d7889f9a`.
Both external executors run Runner 0.2.1 from `6e117b2581f663f29ebd6200fbeb4bd9a33d547f`.
Core and its eight dependencies reported ready; scoped grants, token revocation,
tool-to-Core RPC and frontend integrity passed. Only Core/Billing container IDs
changed; the other fifteen Compose containers retained their IDs (automation was
stopped and restarted in place).

The full pre-change backup is
`/var/backups/voicechat/sislexa-chat-accounting-20260921T174002Z`, with the local
copy in `.sislexa-backups/chat-accounting-20260921T174002Z`. It contains the
PostgreSQL dump, private configuration, image references and a consistent Billing
SQLite snapshot. The dump table of contents and SQLite integrity were verified;
the full PostgreSQL restore drill remains the preceding 0.1.317 verification.
`/etc/voicechat/prebuilt-0.1.318.yml` selects fifteen immutable application images
with no build targets. Retain Billing 1.1.1 during a Core-only rollback if
unbounded reservations exist; reverting its accounting semantics is unsafe.

The first attempt failed because Compose cannot start a paused automation
container; the old Core was restarted and verified before retry. Pause admission
only for the idle check, drain executors, then unpause and stop Core/automation
before invoking Compose. Never leave a paused service in an `up` operation.
A dry run then selected exactly Core and Billing for replacement. Preserve release
metadata overrides only for keys already present in each service's Compose
`environment`: adding equivalent image-default values changes its configuration
hash and causes unnecessary recreation. Server-owned orchestration restores
runner admission and stopped/paused upstream containers even on failure.

A synthetic account completed two real Codex turns with `gpt-5.6-sol`. Billing
settled 30,427 and 49,551 micro-USD of explicitly estimated cost (79,978 total).
Both receipts matched the stable user, tenant and Chat origin; resumed cumulative
usage had a nonzero baseline and cached input was subtracted exactly once. Replay
did not debit twice. A finite policy rejected the next request without increasing
request count or spending. HTTPS login/account, CSRF, saved Chat output and image
upload/viewing passed; standalone local Image Studio on 18897 passed login,
gallery creation, upload, viewing, mobile layout and logout with no page errors.
The synthetic identity was disabled, demoted and all sessions revoked. Temporary
credentials and its two CLI profiles were removed; real ledger/receipt evidence
and the fixture conversation remain for audit. No payment integration was enabled.

### Production 0.1.319 verification

Core 0.1.319 (`c2469456d4ef1c519e61118aea217b1bbe7054dc`, PR #220) completed
through installed `voicechat-deploy` at 2026-09-21 19:07:31 UTC. Its image ID is
`sha256:d7bc9047360084e0e7653099ffb82c6ae4f768ddc60678fcdce5ff32f38f65ac`.
Only the Core container was replaced; sixteen other Compose container IDs were
preserved. SDK 1.1.0, Billing 1.1.1 and Runner 0.2.1 remain unchanged. Both
canonical Core gates passed 2,398 tests with 42 expected skips.

The fresh backup is `/var/backups/voicechat/sislexa-ws-bootstrap-20260921T185942Z`
and `.sislexa-backups/ws-bootstrap-20260921T185942Z` locally. PostgreSQL dump
listing and consistent SQLite integrity checks passed, including the new Core
outbox and Billing ledger. `/etc/voicechat/prebuilt-0.1.319.yml` selects the exact
images; the backup retains the full 0.1.318 overlay for rollback. Dry run selected
only Core for replacement before the server-owned deployment began.

Live acceptance sent a saved Chat command immediately after `claude.active`,
before the initial agents snapshot. It was handled exactly once and reached
Billing, whose finite policy rejected it before executor dispatch. The two earlier
real settlements remained exactly 79,978 micro-USD with zero active reservations.
Provider scopes, dependency readiness, tool RPC and frontend integrity passed
again. Local Image Studio UI/API on 18897/18896 remained ready. The reused synthetic
identity was disabled/demoted again, all sessions revoked, temporary credentials
deleted and its regenerated CLI profiles removed. Ledger and receipt evidence
remain intact. This completes the Chat increment, not the wider Make/background,
Analytics, active-time or payment milestones.

### Production 0.1.320 verification

Core 0.1.320 (`d430423ef0dab1137f456e1c099effa752044bea`, PR #222) deployed
through installed `voicechat-deploy` at 2026-09-21 21:19:07 UTC. Identity 1.2.1
(`b90d9471437a06ee2c1a752d4167ce9e0f7c84ad`, Identity PR #4) preserves session
activity Maps across its JSON RPC boundary. No database migration was required.
Both canonical Core gates passed, including 807 final browser tests each.

The invocation-only overlay is `/etc/voicechat/prebuilt-0.1.320.yml`. Core image
ID is `sha256:2008ff802fda4a110b632f594742b8f2df4ad7321d78d3b0b18ca9c65376bdec`;
Identity image ID is `sha256:ae575f8503f4684201dc521f422b53e456c4be8a3d2c0bbffd351a8c4a7664b7`.
Only those two containers were replaced; 27 other container IDs were unchanged.
The backup is `/var/backups/voicechat/sislexa-users-rpc-20260921T195641Z`, copied
to the workstation's private `.sislexa-backups/users-rpc-20260921T195641Z`.
Its PostgreSQL archive was checked with `pg_restore --list`, not a full restore.

Fifty-seven component/readiness/authorization/frontend-integrity checks passed.
Both reported admin user-list URLs returned HTTP 200 (37–96 ms from the server)
and normal browser sign-in showed the user rows and live session activity without
JavaScript errors. Signup remained HTTP 200. Browser startup nevertheless took
19–20 seconds because its separate monthly usage-summary request held Core's
database lane. This follow-up performance issue remains tracked in
`log/2026-09-22-alexeys-macbook-air-tailae39a6-ts-net-users-page-startup.md`;
fast individual API probes must not be treated as proof of fast page startup.

### Production 0.1.321 verification

Core 0.1.321 (`ec018f207b7f2ac6004d703694f712dc253b1faa`, PR #223) deployed
through installed `voicechat-deploy` at 2026-09-21 21:45:53 UTC. Its monthly
usage-summary query decodes message metadata once and aggregates model groups
once, avoiding the long shared database-lane blockage on Users page startup.
No schema migration was needed. Both canonical Core gates passed (2,402 tests
passed, 42 skipped each), as did the focused SQLite and PostgreSQL checks.

The overlay is `/etc/voicechat/prebuilt-0.1.321.yml`; Core image ID is
`sha256:823f40c88f1519e2ac9e461ba25af9c2dc8b6bad7b523c2f0bffe78227b58529`.
Only Core's container changed; all 28 other container IDs were preserved.
Identity remains 1.2.1. The backup is
`/var/backups/voicechat/sislexa-users-startup-20260921T213853Z`, with a private
workstation copy under `.sislexa-backups/users-startup-20260921T213853Z`.
The PostgreSQL archive passed `pg_restore --list`; this was not a restore drill.
The previous 0.1.320 image and overlay remain available for rollback.

All 57 component/readiness/authorization/frontend-integrity checks passed. A real
Chromium sign-in and full Users navigation displayed the rows in 1,800 ms, versus
19–20 seconds before this query change. Three rounds of both reported user-list
URLs and signup returned HTTP 200 in 59–112 ms with no JavaScript errors. The
temporary administrator and sessions were revoked and removed afterwards.
This verifies the page's bounded monthly query, not unbounded historical reports;
large-range usage analytics still needs precomputed projections.

## Core 0.1.322 owner-library cutover (2026-09-22)

Core PR #226 and release 0.1.322 use commit
`55f5a95bd415676cfde85d763dc69a31b61dcb2f`. Both canonical Core gates exited 0,
including 119 browser cases each. The Linux AMD64 image was built locally from a
clean Git archive and deployed through installed `voicechat-deploy`; only Core's
image changed, with all 26 other running container images retained. Owner service
versions were not upgraded in this rollout. The deployment checked nine managed
components and the subsequent production smoke checked provider grants, rejection
of unauthorized requests, frontend integrity and both execution backends.

The first browser acceptance attempt exceeded the ten-second Users-page threshold;
its cause was not established. A fresh authenticated repeat loaded the users list
in 1,296 ms, had no JavaScript errors and returned all nine sampled Users/signup
requests with HTTP 200 in 65–136 ms. This does not establish a cold-start latency
bound. The temporary diagnostic admin was revoked and deleted after each attempt.

Rollback is release/0.1.321 with its preserved image/configuration. The private
backup at `/var/backups/voicechat/sislexa-direct-libraries-20260922T001850Z` contains
configuration, live SQLite backups and image references. The PostgreSQL dump is
stored in the operator's `.sislexa-backups/direct-libraries-20260922T001850Z`; its
restore listing has 1,145 entries. This checks archive readability, not a restore.

## Owner-artifact cutover 0.1.323 (2026-09-22)

Core PR #227 / `971afbced99e14f1b2411ee48d70a3501882326f` removed the remaining
application adapters, product internals/tests and embedded CLI runner. The clean
release image is `sha256:a2c49174f9586ebc6303b58310d605672fe06dbf21f40284c781f12d5429f4d9`.
Both canonical Core gates passed, including all 126 browser cases. Owner artifacts
are pinned by full source SHA in `deploy/tools.lock.json`, `vendor/owner-artifacts.json`
and the npm lockfile. Thirty-one retired source directories are absent; sixteen
owner-manifest archives were checked for provenance, integrity and exclusion of
internal tests/stories. UI-library archive ownership was checked separately.

Installed `voicechat-deploy` completed at 04:46:08 UTC with all nine managed
components ready. It runs Make 1.2.1, Playwright Reader 1.2.2 (including Browser
Runner), Web Reader 1.2.1, Image Studio 1.1.2, Voice 1.1.0, Identity 1.3.1 and
Billing 1.1.3. The separate runner host runs LLM Runner 0.3.1. Core consumes SDK
1.1.2 and UI Kit 0.1.3/Foundation 0.1.6 directly. Owner test-only follow-ups do
not require replacing an unchanged runtime image.

The persistent controller first checked idle CI/automation/LLM execution, paused
upstream admission and drained runners. The first runner attempt restored 0.2.1
because an order-sensitive mount assertion rejected the same mounts in a different
Docker order. The retry compared complete mount records sorted by destination,
revalidated the original stopped-writer archive and preserved all six volumes.
Runner backup details are in `sislex/llm-runner/docs/operations.md` (PR #11).
Temporary cross-host deployment credentials were verified removed afterwards.

Core's private backup is
`/var/backups/voicechat/sislexa-owner-artifacts-20260922T031600Z`; the PostgreSQL
archive is in the operator's `.sislexa-backups/owner-artifacts-20260922T031600Z`.
This archive was actually restored into an isolated local PostgreSQL database:
8 users, 987 conversations, 7 projects and 4,167 CI runs matched the snapshot.
The temporary restore database was deleted. Provider registries and local ledgers
have consistent SQLite backups; previous images and Compose inputs are retained.

Production checks confirmed provider-specific grants, scope/revocation enforcement,
user/service credential separation and frontend SRI. Real Codex returned the same
expected marker before and after the runner upgrade. Piper produced a 128,276-byte
WAV and Whisper large-v3-turbo completed Russian transcription. The independent
account loaded access/history/machines and fit 390px without JavaScript errors.
Claude login was already expired before deployment and still needs interactive
login; CLI availability is not authenticated provider acceptance.

The first post-deploy login/service probes timed out while account usage reporting
held Core's shared database lane for roughly 26 seconds. A later Users navigation
took 2,808 ms and all nine sampled Users/signup requests returned 200 in 136–197 ms,
but that repeat did not close acceptance: Make could still return 503 behind the
account report. Core PR #228 / 0.1.324 addresses the remaining account-query cause;
its rollout and final tool acceptance must be recorded before closing the plan.

## Core 0.1.324 final extraction acceptance (2026-09-22)

PR #228 / `ddcd07c389196bc2b31b92867e58336b9f76e512` materializes account/period
message metadata before account usage joins. No schema or persisted-data change
was required. Both canonical gates exited 0 (2,345 server tests passed, 42 skipped)
and all three report regressions also passed on PostgreSQL. The clean image is
`sha256:465f1e34a1f7ab191ebaeea4cc0554af0270d2848260e54cd2ce7a6910127dd9`.
Installed voicechat-deploy completed at 05:05:58 UTC; the persistent controller
exited 0 and restored admission. Only Core was replaced; all 26 other running
container IDs and image IDs were preserved.

The first final Users browser run loaded rows in 1,805 ms with no JavaScript
errors. All nine sampled Users/signup requests returned 200 in 64–101 ms. Parallel
account usage/profile/Users samples returned 200 in 69–172 ms. Authenticated
component smoke passed all metadata, readiness, provider grant, scope/revocation,
frontend-integrity and tool-to-Core RPC checks. Browser checks passed Make file
write/preview, Image Studio, Web Reader iframe and actual Chromium navigation/frame.
Studio upload/read/delete preserved the exact bytes. Standalone Account loaded
its tabs and fit 390px without JavaScript errors. A real Codex completion through
0.1.324 again returned the expected marker. Voice service images are unchanged
from the successful 0.1.323 synthesis/transcription check above.

The temporary administrator/sessions were revoked and deleted after acceptance,
and its isolated profiles were removed from both runners. Test conversations were
deleted through their API. Production credentials were not copied into source or
published artifacts. Existing Claude login expiry remains the limitation described
above; no successful Claude completion is claimed.

The 0.1.324 operator Compose chain included
`/etc/voicechat/prebuilt-0.1.324.yml` (superseded by 0.1.325 below). Its effective configuration has fifteen pinned
application images and zero build targets, so a standard installed deploy reuses
the accepted artifacts. Replace this active overlay when preparing a later release;
leaving an older overlay last would override new image inputs. The previous operator
environment, full effective Compose definition, container inventory, rollback
0.1.323 overlay and deployment result are in
`/var/backups/voicechat/sislexa-account-usage-324-20260922T050437Z`.
It references the actually restored 0.1.323 data backup. Rollback to Core 0.1.323
retains the same owner images and data format; it also reintroduces the slow report.


## Independent device-client deployment (Core 0.1.325)

Core 0.1.325 (`823ce54a94c7cca5e2b65da1a6b9a369fe94be27`) consumes Agent
0.20.0 and Desktop 1.0.2 owner artifacts. The active operator Compose chain ends
with `/etc/voicechat/client-artifacts-0.1.325.yml` and
`/etc/voicechat/prebuilt-0.1.325.yml`. The former mounts
`/opt/sislexa/client-artifacts` read-only at `/client-artifacts` and sets
`VC_AGENT_APP`, `VC_DESKTOP_APP` and `VC_LOGIN_APPLICATION` to versioned DMGs.
Downloads no longer depend on retired Core source/build directories. Only macOS
ARM64 installers were built in this rollout; other platforms require owner builds.

Desktop uses the secure custom origin `sislexa://app`; Core allows that exact
origin by default. An operator-provided `VC_CORS_ORIGINS` override must include
it for Desktop login. Standard HTTPS certificate validation still applies.
Production acceptance exercised actual Desktop login, published Agent connection
and exec, installer SHA-256, all managed dependencies and Web tool/account flows.
Installed `voicechat-deploy` replaced only Core. Backup and rollback to 0.1.324 are
recorded in `/var/backups/voicechat/sislexa-agent-desktop-325-20260922T080207Z`.

### Retired work-runner volume removal (2026-09-20)

On core host `89.125.68.35`, `voiceaichat_vc-runner-work-data` contained about
2.5 GiB of retired `cli-users` profiles. With explicit operator approval, removed
only this volume using `docker volume rm`. Immediately before deletion, verified
that no running or stopped container referenced it and no container bind-mounted
its data directory. Confirmed the volume was absent afterward.

The active work runner on `45.135.182.251` remains healthy and uses the separate
`llm-runner-work-data` volume on that host. The destination migration backup
`/var/backups/llm-runner/from-core-20260919/profiles.tar.gz` remains intact
(1430635304 bytes); a complete archive scan passed and found 3455 work-data entries.
Rollback now requires the retained backup or current remote profiles rather than
the deleted historical core-host volume. No current-file checksum comparison
against the migration archive was performed.

After deletion, Core 0.1.316 health and all seven dependency readiness checks
passed. The root filesystem reported about 11 GiB available; this is an observed
free-space snapshot, not an amount attributed entirely to the 2.5 GiB removal.


### Production cleanup candidates (2026-09-20 snapshot)

After the retired work-data volume removal, core-host Docker reported no
reclaimable images and no build cache. Unreferenced `vc-codex` remains about
357 MiB and `vc-claude` about 24 KiB; these are historical credential/session
profiles, not generic caches. Three anonymous unreferenced volumes are only
4 KiB each. Do not infer safe deletion of profile data from an unused flag.

Re-downloadable host caches include npm `_cacache` (149 MiB), apt archives
(135 MiB directory), Electron (102 MiB) and Playwright browsers (656 MiB).
No container mounted `/root` or those cache directories, and no process used
`/root/.cache/ms-playwright` at audit time. Removing browser caches can require
reinstallation before the next host-side browser test; recheck active work first.
System journal uses 512 MiB. Reduce archived journal retention if approved;
compressing rotated `syslog.1` (225 MiB) can retain evidence with less disk use.
Do not remove active logs indiscriminately.

Backups occupy about 3.8 GiB (`voicechat` 2.4 GiB, `llm-runner` 1.3 GiB) and
`/root/ChatAI/projects` about 4.4 GiB. Backup retention needs an explicit choice of
recovery points; project directories need the application's tracked cleanup
workflow. No additional candidates were deleted during this audit.

## Cross-service accounting and independent browser UI (Core 0.1.329)

Core 0.1.329 (`c6c97eb1b1772a156ad5806bdcdb008e28c55c39`) deployed through
the installed `voicechat-deploy` flow on 2026-09-22. The release adds the managed
Analytics dependency and the Core proxy for authenticated account reports and
activity intervals. Production runs Identity 1.3.2
(`a64928e585c774d139a50fde5c2db1bdaff3c798`), Billing 1.2.0
(`9ecb733d50ddc96774ddf382268918f6c2f5459e`) and Analytics 1.2.2
(`5a8a6542b798df351cb876a843452133dc717b14`). All ten managed components
reported ready after the installed deploy completed.

The first Analytics deployment exposed an incorrect minimum Billing API
requirement: Billing application 1.2.0 publishes its report route under API 1.1.0.
Analytics 1.2.1 corrected that compatibility declaration. The authenticated
browser acceptance then found that the account view recalculated its implicit
report end time on every render, repeatedly issuing successful report requests
without leaving the loading state. Analytics 1.2.2 captures one boundary per
mounted view and includes the regression test.

Core UI 1.3.1 (`0326fa05402bcdf45289cbc1f536e8a76296a695`) was installed
with `voicechat-ui-deploy` as the active immutable browser release. The previous
1.3.0 release remains installed for rollback. The Core container ID and start time
were unchanged by both UI activations. Production Chromium acceptance signed in
with a temporary developer account, opened `#/account`, rendered cost, token and
active-time totals, and observed exactly one 200 response from
`/api/analytics/account` plus a successful activity write. No page or request
errors occurred. The temporary account and sessions were deleted afterward.

The operator overlay is `/etc/voicechat/prebuilt-0.1.329.yml`; component
configuration remains under `/etc/voicechat/components-0.1.315`. The private
workstation backup is
`.sislexa-backups/cross-service-accounting-20260922T234810`; its PostgreSQL
archive passed `pg_restore --list`, while this was not a full restore drill.
Rollback can reactivate Core UI 1.3.0 without restarting Core. A backend rollback
uses the retained 0.1.328 release checkout/image and must also remove the Analytics
Compose/config additions as one configuration change.

## Team tenants and shared budgets (Core 0.1.330)

Core 0.1.330 (`8f7444340e7490a518515c6658a0e11e46891f84`) deployed through the
installed `voicechat-deploy` flow on 2026-09-23. Production runs Identity 1.4.2
(`c7aaebd15a607887e137d997a9efd1cdcd6ebcaa`), Billing 1.2.2
(`bf811d60c3a7f4764910ce94b5d67fa8076e891c`) and the unchanged Analytics
1.2.2. All ten managed components reported ready. The active operator overlay is
`/etc/voicechat/prebuilt-0.1.330.yml`; component configuration remains under
`/etc/voicechat/components-0.1.315`.

Billing 1.2.2 forwards `x-sislexa-tenant-id` when it asks Identity for a live user
verdict. Identity remains responsible for membership validation, and Billing still
rejects a returned tenant that differs from the requested tenant. Without this
forwarding, a valid team request was verified in the user's personal tenant and
failed with `tenant_access_denied`. The production acceptance used two users in one
team with a 100 micro-USD policy: the first 60 micro-USD reservation made a second
60 micro-USD reservation fail with `budget_exhausted`; releasing the first hold let
the second user reserve 60. Reservation principals retained the individual user ID
and shared the team tenant ID. The test policy was restored to unlimited afterward.

The same acceptance created a team, invited and accepted a member, rejected an
outsider's selected-tenant request, transferred a project and its project
conversation from a personal tenant, and verified that the personal context no
longer exposed them. Project ACLs remain explicit inside a team: the invited tenant
member received project detail access only after the project owner added that user
as a project member. Temporary projects, teams, accounts and sessions were deleted
after acceptance.

Core UI 1.4.0 (`0d8c68a916715915c7cc8d61bbf018fa76387942`) was installed and
activated with `voicechat-ui-deploy`. Core's container ID and start time did not
change. UI 1.3.1 remains the previous activation for immediate rollback.
Production Chromium acceptance signed in, opened `#/account`, listed personal and
team workspaces, selected the team, rendered its member and role, and rendered the
cost, token and active-time sections.

The first Core image attempt copied 123 files with mode `0600` and two directories
with mode `0700` from the production release checkout. The runtime drops to the
`node` user, so it first failed to read `config.ts` and then could not traverse the
`browserUi` directory. Core stayed on 0.1.329 while the checkout and image modes
were normalized, then the exact 0.1.330 source was redeployed successfully. When an
image is built from an operator checkout, verify that every tracked runtime file is
readable and every tracked parent directory is traversable by the runtime user;
also run a read probe as that user before changing the active overlay.

The pre-deploy backup is
`/var/backups/voicechat/sislexa-team-tenants-20260923T005057Z`; its workstation
copy is `.sislexa-backups/team-tenants-20260923T005057Z`. The PostgreSQL custom
archive passed `pg_restore --list` with 1,155 entries, and the copied archive and
Billing snapshot hashes match their server copies. This validated archive
readability, not a restore drill. The 0.1.329 Core image, Identity 1.3.2 image,
Billing 1.2.1 image and UI 1.3.1 release remain available as rollback inputs.

## Delivery Control coordinator foundation (2026-09-24)

The independent coordinator API 0.3.1 runs on the LLM Runner host
`45.135.182.251`, reached through Core `89.125.68.35` and WireGuard `10.77.0.2`.
`delivery-control.service` uses a dedicated unprivileged account, a 256 MiB memory
limit and 50% CPU quota. API access is loopback-only at `127.0.0.1:8798`.
The independent PostgreSQL 17 container `delivery-control-postgres` listens on
`127.0.0.1:15478`, uses volume `delivery-control-postgres-data`, and is capped at
384 MiB / 0.5 CPU. All three LLM Runner container IDs, start times and health states
were unchanged by this deployment.

The owner repository is [sislex/delivery-control](https://github.com/sislex/delivery-control).
The current published/deployed source is
`a2963b67b12fc6dc68d869e28ebc7d72f77c0b62`, installed at
`/opt/delivery-control/releases/0.3.1-a2963b67b12f`. Source archive SHA-256:
`591612eb481c0ba4dffed501bef6323ae20c13b333d97985aca1ae855f4f406c`.
Archives are retained under `/opt/delivery-control/artifacts`; `release.json`
records provenance, acceptance and activation. The immediately previous 0.3.0 installation and saved service unit remain
available; both use state schema v3. The pre-0.3.1 backup is
`/var/backups/delivery-control/control-20260924T224842Z-0bcd6723b857.dump`.
The older 0.2.0 installation uses schema v2: rolling back to that version requires
the matching v2 snapshot as well as its unit; source-only rollback is incompatible.
The pre-v3 migration snapshot is
`/var/backups/delivery-control/control-20260924T181654Z-a67e87811a1d.dump`, with
its private JSON checksum manifest. Migration adds reviewed retry limits while
preserving the paused run, task evidence and source verification.

Credentials stay private under `/etc/delivery-control`. The daily
`delivery-control-backup.timer` now invokes the 0.3.1 backup script with the exact
release identifier. One consistent PostgreSQL snapshot contains state, events,
command receipts and artifact metadata/bytes. Retention keeps 14 validated
archive/manifest pairs; legacy files are preserved and reported separately.
The updated oneshot service completed successfully. A synthetic disposable
restore drill verified binary hashes, paused recovery, invalidated sessions,
retention and corruption refusal. Backups remain local; encrypted off-host
replication and secret escrow have not been provisioned. See the owner's
[backup and recovery procedure](https://github.com/sislex/delivery-control/blob/a2963b67b12fc6dc68d869e28ebc7d72f77c0b62/docs/backup-restore.md).

The shared-chat run is pinned to Core commit
`1e76f1828e8cc8fcb3203d9820007677ce1c5aa0`: 37 tasks, **S0 implementing** at the 0.3.1 commissioning checkpoint.
Read the control API for subsequent live status; this document is not a queue lock.
B01–B05 are recorded as done through explicit external bootstrap acceptance,
with published source commits and validation evidence. B05's Core implementation
is `95eaf002fa9c266891e0ba837c463ac0b2be8395` (see
[release adapter](../delivery-release-adapter.md)). Acceptance records operator-led
implementation rather than inventing worker attempts. B06 is executing through the real queue on one enrolled machine,
`alexeys-macbook-air`, with one slot `alexeys-macbook-air-w0`. No S1 product task
has started and S0 is not accepted.

The API verifies pinned Markdown against its compiled manifest and DAG, reserves
machine resources, fences task and role leases, and shares durable events and
idempotent commands. Separate host supervisors provide independent slots,
per-attempt clones/runtime names, Codex execution, owner gates, process cleanup
and restart recovery. Scheduling budgets are not OS resource containment;
external runtime lifecycle needs owner adapters. The operator CLI adds grouped
queue/workspace/resource visibility, drain/undrain, cancellation with cleanup
acknowledgment and reviewed retries. Immutable chunked artifacts have per-file,
per-attempt and global quotas, with 30-day retention protecting active/review-pending
work. Operator mutation journals preserve idempotency keys across restarts.
Enrollment and persistent user-service instructions are in the owner's
[worker guide](https://github.com/sislex/delivery-control/blob/a2963b67b12fc6dc68d869e28ebc7d72f77c0b62/docs/workers.md);
shared status and audited commands are in the
[operator guide](https://github.com/sislex/delivery-control/blob/a2963b67b12fc6dc68d869e28ebc7d72f77c0b62/docs/operator-cli.md).

B04 owner typecheck/tests/build passed on macOS and Linux. Three disposable
PostgreSQL API scenarios and three-slot fault/cancellation scenarios verified
migration, artifact integrity/quotas/retention, sibling independence, command
cleanup, fresh-epoch retry and supervisor restart. The earlier B03 proof used
three real Codex CLI workers producing independently gated fixture patches.
Core's full B05 gate passed, including release adapter lock/fencing/recovery
regressions, workspace suites, build and browser integration. B06 still owns trusted publication,
verifier integration, browser activation commissioning, release/QA/defect
orchestration and stage acceptance. No stage-advance API exists.

Operators can forward local `18798` to runner loopback `8798` through Core using
`HostKeyAlias=45.135.182.251` for the existing verified host key. Local connection
metadata and the private administrator token are under
`~/.config/sislexa/delivery-control`; never distribute them to ordinary workers.
Each physical worker machine needs its own token and one supervisor with separate
slots; multiple agents must not share task checkouts or enroll one host twice.


The installed Mac worker and restricted SSH tunnel are persistent per-user
LaunchAgents, started at login. The tunnel uses a forwarding-only account through
Core to the coordinator and exposes local `127.0.0.1:18798`; it cannot open a shell
or forward arbitrary destinations. Worker configuration and its own token remain
private under `~/.config/sislexa/delivery-control`. Tools are in
`~/.local/share/sislexa/delivery-control`; task clones are under the separate
`~/.local/share/sislexa/delivery-workspaces` root. LaunchAgent labels are
`com.sislexa.delivery-worker.alexeys-macbook-air` and
`com.sislexa.delivery-tunnel.alexeys-macbook-air`. Enrollment is not repeated when
opening another interactive CLI session; additional slots require reviewed capacity.

The one-worker B06 trial found and corrected reclaimable-memory admission,
explicit non-secret runtime-variable handoff, source-expression false positives
in patch scanning, and loss of blocked summaries/partial patches. Version 0.3.1
retains blocked work for review and prevents blind model retries. Its owner gate
passed on macOS and Linux; three disposable PostgreSQL API scenarios and a
three-process deterministic blocked-result rehearsal passed. That rehearsal did
not enroll more real model workers. See the owner
[0.3.1 evidence](https://github.com/sislex/delivery-control/blob/a2963b67b12fc6dc68d869e28ebc7d72f77c0b62/docs/acceptance-0.3.1.md).

B06 attempt 1 returned blocked. Its partial control-plane implementation is
preserved on `delivery/shared-chat-v1/B06-checkpoint`, not in deployed main. The
continuation base `d96d193d02f4b622a789d73fc44a8c7b0c9e2351` combines this work with
0.3.1 and explicit remaining implementation criteria; its 33 owner tests, build
and four fresh PostgreSQL scenarios passed. Attempt 2 runs from that exact base
in a new isolated clone. Concrete trusted publication/release adapters and the
automatic QA/defect/stage workflow still require completion and commissioning.
The live coordinator remains on schema v3; no partial v4 migration was deployed.

## S2 Make frontend runtime correction (2026-09-27)

The initial Core 0.1.332 cutover started Make API 1.2.2 but its frontend image
restarted: the owner server resolved the frontend directory from
`APPLICATION_CATALOG.paths[0]`, which is intentionally absent for external
repositories. The operator restored only the previous Make frontend image while
leaving Core and the other S2 services active. Make 1.2.3 fixes the directory to
`packages/make-app/dist`, sets the frontend API metadata to the panel's 2.0.0
contract, and adds a real startup/manifest check to its owner gate. Core pins its
clean owner archive and source commit in `dependency-snapshots.json`,
`vendor/owner-artifacts.json`, and `deploy/tools.lock.json`. Before replacing the
temporary overlay, start the exact frontend image and verify `/v1/health` and
`/manifest.json`; Core readiness alone did not detect this container failure.

## S3 provider source pins (2026-09-27)

The A04 Core implementation consumes accepted A01–A03 provider sources through
four content-addressed archives: Identity, Billing, LLM Runner, and Runner
Contracts. `deploy/s3-provider-artifacts.json` records each owner repository,
exact source commit, archive digest, provided interface, and consumer task.
`vendor/owner-artifacts.json`, `deploy/tools.lock.json`, and the npm lockfile
carry the matching pins. Refresh this provider inventory when promoting newer
owner archives, together with the exact source allowlist in
`scripts/a07-composition.mjs`; retaining the historical source values causes the composition
gate to reject an otherwise valid pin update. `scripts/s3-provider-artifacts.test.mjs` verifies the
archive bytes and embedded release provenance before Core accepts them.
Core's database ownership manifest also assigns the provider's three new
application registry tables to Identity so SQLite and PostgreSQL schema checks
agree after the archive update.

Identity and Billing are outside the automated release train for this reason: release them from
the owner repository, publish with `scripts/owner-release-publish.mjs --source <clean clone>`, then
run `scripts/release-composition.mjs apply --dir <downloaded releases>` and update this inventory and
the `requiredSources` allowlist by hand (Billing 1.2.6 on 2026-11-21, Identity 1.6.3 on 2026-12-03, LLM Runner 0.3.13 on 2026-12-11;
also the public compose image `deploy/public/docker-compose.yml`).

These are development dependencies for A04 and do not deploy the S3 services.
The S2 browser/desktop release snapshot in `dependency-snapshots.json` remains
unchanged; publish and verify S3 service images separately when releasing S3.

## Окружения: наблюдение и переключение образов (environments-v1, C03)

`scripts/prod/environment_observe.py` в чекауте окружения печатает, что запущено: сервис, образ,
его ID, коммит и здоровье; ничего не меняет. Контейнер, запущенный по ID (`sha256:…` из
`/etc/voicechat/local-owner-images.yml`), всё равно считается образом владельца, если этот ID
помечен тегом `ghcr.io/sislex/<образ>:<коммит>`. `scripts/prod/environment-apply.sh --switches
<file> --operation <id>` переключает только перечисленные сервисы на неизменяемые образы
владельцев: сначала `docker pull` всех (отказ — exit 20, ничего не переключено), потом
`/etc/voicechat/environment-overrides/<id>.yml` и ссылка `current.yml`, `up -d --no-build
--no-deps`, ожидание здоровья; нездоровый сервис возвращается на прежние образы (exit 30).
Kanban invokes the script without a process `COMPOSE_FILE`; production keeps its Compose
chain in the checkout `.env`. Before any pull or mutation, `environment-apply.sh` calls
`python3 scripts/prod/compose_env.py chain`: a non-empty process `COMPOSE_FILE` wins, then
the checkout `.env` value, then default Compose files (including `docker-compose.yml` and
`docker-compose.override.yml` when present). Existing discovery of `compose.yaml`,
`compose.yml` and `docker-compose.yaml` is retained. An absent chain exits 2 without changes.
The overrides directory comes from non-empty process `VC_ENVIRONMENT_OVERRIDES`, then the
checkout `.env`, then `/etc/voicechat/environment-overrides`. Its `current.yml` is placed
last, exactly once, even when the incoming chain already repeats it.

`compose_env.py get <KEY> [--file .env]` reads literal values without executing shell code
or expanding variables. It accepts assignments, optional `export`, blank lines and comments,
strips surrounding single/double quotes, and uses the last assignment for duplicate keys.
Missing keys/files print an empty line with exit 0; malformed files exit 3 without a value.
`chain [--file .env]` uses the same parser when it needs the file. Apply maps configuration
errors to its existing exit 2; its CLI, JSON progress lines, pull failure exit 20 and rollback
exit 30 remain unchanged. `scripts/prod/test_environment_scripts.py` records effective
`COMPOSE_FILE` with fake Docker for production `.env`, process precedence, defaults, overrides
and repeated apply. These checks do not commission or deploy an environment.
`release-manager-deploy.sh` подключает `current.yml` к цепочке compose и закрепляет остальные
сервисы на запущенных образах, поэтому выкат Core переключений окружения не откатывает; сервис,
образ которого изменил сам релиз (состав релиза), переключается на него
(`owner_image_switches.py`, заранее явный `docker pull`).

## Managed stands

Core persists Storybook session intents (agent, workspace, path, original command,
and selected port) in app config `storybook.sessions`. After a Core restart, the
first session refresh with an online agent adopts the recorded port when its
`/index.json` identifies Storybook; otherwise it launches the saved command again.
Each intent gets at most one recovery attempt per Core process. Recovery failures
report `stopped` with an error and retain the intent for the next restart or a
manual start. Explicit Stop removes the intent, including before recovery; closing
Core preserves it. Opening stand Storybook uses this same recovery path (a newly
launched process must finish becoming ready before it can be opened).

`deploy/compose.stand.yml` layers over `docker-compose.yml`: Core publishes only
`${VC_STAND_LAN_ADDRESS:-127.0.0.1}:${VC_STAND_PORT}:8787`, has no `/run/voicechat` host mount, and uses
`${VC_DATA_VOLUME}` for `vc-data`. Caddy belongs to the inactive `public` profile.
It also exposes `host.docker.internal` through Docker's `host-gateway`, so primary
stand containers can reach agent-managed links. This overlay requires Docker
Compose with `!override` support.

For a module placed on a secondary machine, use role `module` and the chain
`docker-compose.yml:deploy/compose.stand-module.yml`. One or more of the `make`,
`image-studio`, `reader`, or `playwright-reader` profiles select the modules of
that machine. The module overlay publishes no ports and excludes Core, Postgres and
primary-only runners. Every active module service receives the same
`host.docker.internal:host-gateway` mapping (the check accepts Compose's `host=ip` rendering
too: Docker Desktop on macOS prints `host.docker.internal=host-gateway`, which failed the
U03 Make module); its service and database URLs come
from reserved values in `stand.env` and point to stable agent tunnel ports. The
primary chain retains the compose-name defaults, so production output is unchanged.

Core pins agent 0.24.4 (contracts 1.4.2): startup recovery recognises its own dev stand process groups even
when the saved leader (`npm run …`, which rewrites its process title) shows no environment to `ps -E` or
`/proc/<pid>/environ`; the marker is read from the rest of the group, so an agent restart replaces its
processes instead of leaving orphans on the stand ports. Agent 0.24.3 (contracts 1.4.1): dev stand processes report the real spawn failure, log every
start/stop/failure, remove failed starts (registry entry and worktree, never recovered) and stop stale own
port owners before a new stand starts (stand-agent-v1 B01). Agent 0.24.0 (contracts 1.4.0) manages the dev stand gateway, recovers dev stand
components after an agent restart, and on component replacement keeps the old process until the new
one is ready, then switches the stand manifest (`sha`, `url`, `devBuildId`, `startedAt`) atomically
before retiring the old process (stand-fixes-v1 B02). Before 0.24.0 a replacement could report
success while the manifest still pointed at the stopped process (`dev_upstream_unavailable`).

Agent 0.23.0 (contracts 1.3.0) added the `devProcess.start/stop/status/logs` RPC
for dev stands (dev-lane-v1 C01): the agent runs a component from a branch checkout in dev mode
without Docker. Agents older than 0.23.0 answer these calls with an unknown-method error; the rest
of the protocol is unchanged.

Agent 0.22.2 (contracts 1.2.2) added a WebSocket heartbeat (ping every 15 s, reconnect after
30 s without any inbound frame — a route change such as turning off an exit node left agent 0.22.1
connected to nothing), the project Git write check in a temporary repository (0.22.1 reported
«insufficient permissions» for any token) and the Docker bridge address when `docker0` has no
carrier.

On macOS the agent runs under launchd, where Docker Desktop's `credsStore: desktop` hangs on
`docker-credential-desktop get` (no keychain access), so private GHCR images never download. The
agent therefore uses its own Docker configuration: `DOCKER_CONFIG=~/.config/sislexa/agent-docker`
in `~/.voicechat-agent/agent.env` (0600), which `run.sh` sources since agent 0.22.1; installs and
updates rewrite `run.sh` and the launchd plist but never `agent.env` (an update to 0.22.0 dropped a
plist `EnvironmentVariables` entry). That directory
(0700) holds `config.json` (0600) with `currentContext: desktop-linux`, `cliPluginsExtraDirs`
pointing at `~/.docker/cli-plugins`, no `credsStore`, and a GHCR login made with a classic token
limited to `read:packages`; `contexts` is a symlink to `~/.docker/contexts`. The owner logs in once:
`pbpaste | DOCKER_CONFIG=~/.config/sislexa/agent-docker docker login ghcr.io -u sislex --password-stdin`.

Module profiles on the primary. `compose.stand.yml` puts `make`, `image-studio`,
`playwright-reader` and `browser-runner` (with `reader`, already profiled) behind
their module profiles, and turns the Core, Kanban and Web Reader `depends_on` on
them into `required: false`. The primary runs a module only when `COMPOSE_PROFILES`
in `stand.env` lists it; Kanban (environments-v3 C17) lists the modules placed on the
primary. A Kanban that writes only `postgres,kanban` (0.1.5 and older) therefore starts
a stand of this Core without modules.

Apple Silicon. Owner images are published for linux/amd64 only. When `docker pull` reports
`no matching manifest` (an arm64 machine), the pull stage retries with
`--platform linux/amd64` (so does `environment-apply.sh` for switched images); Docker Desktop then runs those services under emulation, and the
readiness probe already warns about the architecture.

Link targets. An agent link connects to `127.0.0.1:<port>` on its server machine, so a
service called from another machine (Postgres on the primary, a module on a module
machine) must be published on loopback there. The optional `stand.env` key
`VC_STAND_LINK_PORTS=service:target:published,...` (written by Kanban; not a user
setting) lists them: `environment_stand.py` generates
`<VC_ENVIRONMENT_OVERRIDES>/stand-links.yml` with `127.0.0.1:<published>:<target>`
ports, appends it before `current.yml`, and refuses any published port that is not
the Core stand port or a listed loopback link port. Published ports lie in
17000–17799 and are unique per machine; caddy cannot be listed.

Stage 4 address options are read from the checkout `.env`, never ambient settings.
`VC_STAND_VPN_ADDRESS` publishes only the listed link ports on that IPv4 address
instead of loopback; unspecified, loopback, multicast, reserved and link-local
addresses are rejected. Tailscale's 100.64.0.0/10 addresses are accepted. VPN
membership and grants are commissioned separately by the owner and link manager.
`VC_STAND_LAN_ADDRESS` publishes the primary Core on that address through the generated
`stand-lan` proxy (`deploy/compose.stand-lan.yml`, Caddy on container port 8780 forwarding to
`voicechat:8787`); Core itself stays on `127.0.0.1:<VC_STAND_PORT>` and the health probe uses
the LAN address. Docker Desktop cannot publish one container port on two non-loopback
addresses (LAN and a VPN link): such a container is not created (U04 on M1, Docker 29.8.1).
The address must belong to RFC 1918 (10/8, 172.16/12 or 192.168/16).

Docker Desktop on macOS publishes a specific host address through a helper port in its
VM and releases the helper of a replaced container asynchronously, so recreating a
service published on a VPN address can fail with `address already in use`
(U04: `127.0.0.1:55040` on M1). The `start` stage retries `compose up` up to three
times, five seconds apart (`VC_STAND_START_RETRY_SECONDS`), only for that error. Before a
retry it removes the project's containers left in `created` state: such a container lost
its networks when port setup failed and would otherwise start detached (U04: `voicechat`
looping on `getaddrinfo EAI_AGAIN postgres`). A
failed command's last output lines (setting values redacted) follow
`Stand operation failed:` in the failed event's `log`.

`VC_STAND_UPSTREAMS=make=100.64.1.2:17100|100.64.1.3:17100;reader=host.docker.internal:17101`
generates `deploy/compose.stand-lb.yml` and `deploy/Caddyfile.stand-lb` in the stand
checkout. The internal-only `module-lb` Caddy service uses a separate listener per
module, round-robin selection, `/v1/health` active checks and passive removal for
30 seconds after a failed request or 5xx response. Supported names and listener
ports are declared in `environment_stand.py:MODULES`. Corresponding `VC_*_URL`
values are replaced with `http://module-lb:<module-port>` before Compose resolves
all consumers. Endpoint syntax is a hostname or IPv4 address and a port; URLs,
paths, duplicate modules/endpoints and unknown modules are rejected. The generated
overlay precedes link overrides and `current.yml`.

`environment-files-snapshot.sh` streams the production data volume through `docker run
--log-driver none` (the default JSON log would store the whole archive a second time) and
refuses with exit 3 when the output directory lacks the volume's apparent size plus a margin of
1 GiB or 10 %. GNU tar exit status 1 (`file changed as we read it` on the live volume) keeps the
complete archive: `migrate` runs before the write freeze, and `cutover` takes its final archive
read-only. U04 `migrate` filled the production disk without both: Postgres reported one
`could not extend file … No space left on device` and Kanban restarted.

The stand script records its final Compose chain (without `current.yml`) in
`<VC_ENVIRONMENT_OVERRIDES>/stand-chain`; `environment-apply.sh` uses it when the process has no
`COMPOSE_FILE`, so a switched service keeps the generated link, LAN and balancer overlays (U04: a
Make replica switched with only the `.env` chain lost its published link port and the environment
had no reachable Make).

`VC_STAND_PUBLIC=1` with a DNS name in `VC_PUBLIC_HOST` enables profile `public`
only for role `primary`. Without this opt-in, explicitly selecting `public` is
rejected. `deploy/Caddyfile.stand-public` obtains automatic public TLS certificates
and forwards public requests through Core, including its configured module URLs;
`/internal/*` remains hidden. Module stands cannot request public or LAN access.
The operator must arrange DNS and inbound HTTP/HTTPS on the primary server before
commissioning; these scripts do not configure DNS, VPN membership or firewalls.
All options retain production project/volume/socket and container isolation checks.

Run `bash scripts/prod/environment-provision.sh --operation <id> --role primary`
in the primary stand checkout, or pass `--role module` in a module checkout.
`primary` remains the default for compatibility. Its `.env` normally links to
`../../config/stand.env`; the parser in
`compose_env.py` reads settings without executing shell code. All reserved
settings from the environments plan must be nonempty. The scripts validate the
stand Compose chain, postgres/kanban profiles, port, release commit prefix,
project-specific data volume, serial build settings and resolved Compose model.
They refuse the production checkout identified by readable
`/etc/voicechat/production.env`, the production data volume and public profiles without opt-in.
The checkout settings take precedence over ambient Compose/VC settings; an
existing `VC_ENVIRONMENT_OVERRIDES/current.yml` is appended once.

Provision emits JSON lines with `stage`, `status` and `log`: `config`, `build`,
`pull`, `start`, `health`, each running then passed or failed. Core metadata comes
from the selected release version, Git HEAD and `apps/server/release.json`.
`voicechat` and `automation-runner` build sequentially; missing images of active
services without builds are pulled. Start uses `--no-build --pull never`.
Primary health requires Core's `ok=true` and exact HEAD; module health has no
local Core endpoint. Both roles require all active services running and healthy
containers wherever a healthcheck exists. The timeout is
`VC_ENVIRONMENT_START_TIMEOUT` (default 300 seconds). Failure leaves containers
for inspection and emits redacted `ps -a` and Core log diagnostics. Raw command
errors are suppressed, and every nonempty `.env` value is redacted in log text.
Exit codes are 0 success, 2 arguments, 10 configuration, 20 pull, 25 build and
30 start/health.

`bash scripts/prod/environment-remove.sh --operation <id> [--delete-data]`
uses the same validation and emits `down`, plus `volumes` when deleting data.
It runs Compose down with `--remove-orphans`, optionally `--volumes`, and removes
the named stand data volume and remaining volumes labelled with its project.
Exit codes are 0, 2, 10 and 30. Neither command removes checkout files; the
controller owns manifest verification and directory cleanup.

The fake Docker/curl tests in `scripts/prod/test_environment_stands.py` are
included by `test_environment_scripts.py`. Its `load_tests` hook accepts
zero-based `TOOLING_TEST_SHARD=index/count` and selects every count-th case
from the flattened suite. The tooling runner launches four separate processes;
without the variable, the Python entry point runs the complete suite. Each
case retains its own temporary directory. Controlled deployment scenarios in
`affected-check.test.mjs` and UI delivery scenarios in `browser-ui-release.test.mjs`
run with concurrency three; the SIGKILL observation case runs after the other
controlled deployment scenarios to preserve its immediate-state assertion.
Deployment tests run a temporary executable copy of `scripts/prod/deploy.sh`
with `/etc/voicechat/production.env` redirected to the fixture checkout.
The detached child reuses that copy via `$0`. The rotation stub records a
single `--install` after a healthy deployment with `SISLEXA_COMPONENTS_DIR`
configured. Without the fixture environment file it must receive no calls.
For local Linux regression runs, set `TMPDIR` to a private directory outside
the checkout, for example `TMPDIR="$(mktemp -d "$HOME/gate.XXXXXX")" npm run gate:release`
under a private home. The tooling runner creates temporary homes there and
clears `DELIVERY_ATTEMPT_ROOT`. A world-writable ancestor such as `/tmp`
causes `delivery_authority_rejected` before rotation can be tested.
The real Compose config-only test
skips when Docker Compose is unavailable; it never starts services. Machine
commissioning (Docker access, owner images, runner authentication, resources
and end-to-end creation/removal) remains an operator/integration step.

<!-- release-train:f1f867f4-d2a8-4cd2-b9b1-5251f6e4b86b -->
- sislex/make: 1.4.2
- sislex/sislexa-kanban: 0.2.14

<!-- release-train:20f8fcbc-e2a1-4c2a-ab5b-fc4b322575bd -->
- sislex/make: 1.4.3

## Production Compose layers and stand lease ports

Production combines the root `docker-compose.yml`, selected repository overlays
`deploy/compose.*.yml`, and host overrides `/etc/voicechat/*.yml` (including
nested environment/release overrides). These are groups, not a fixed file list
or a rule for their ordering. Read the exact applied list, in order, from the
`com.docker.compose.project.config_files` label of `voiceaichat-voicechat-1`:

```sh
docker inspect voiceaichat-voicechat-1 --format '{{ index .Config.Labels "com.docker.compose.project.config_files" }}'
```

The production label and effective port bindings were checked on 2026-10-14.
The applied host layer `/etc/voicechat/make-stand.yml` publishes TCP ports
8790–8794 on `caddy`; `voicechat` uses internal `expose: ["8790-8794"]` for
this range, not host port publication. Other services using the same internal
port numbers do not thereby publish stand ports. The root Compose file alone
cannot describe the resulting production configuration.

Caddy terminates HTTPS with `tls internal` and proxies each lease port to
`voicechat:{http.request.port}` over HTTP. Lease URLs use the same host and
certificate as the main HTTPS endpoint on port 443; live certificate SHA-256
fingerprints matched on 443 and all five lease ports during the check.
Before opening a preview, visit `https://<host>` and confirm the internal-CA
certificate once in the same browser context, then open the preview on that
same host. A different host, browser context or renewed certificate may require
confirmation again; browser preview behavior still needs verification in that
context. See [Core dev stand access ports](#core-dev-stand-access-ports) for
lease configuration and commissioning checks.

## Core dev stand access ports

`POST /api/dev-stand-access` also accepts optional integer `port` (1024–65535).
It targets that port on the stand machine; omission targets the gateway.
Leases are isolated by user, host project, stand and requested port, so Storybook
and gateway sessions can coexist. Cookie isolation and header rewriting remain
the same. Make stand `storybook/open` uses the proxy service directly for the
Storybook session port when the pool is enabled; otherwise it uses the machine
bridge. Production commissioning still requires the published port pool and
browser WebSocket/HMR verification.

Core's `POST /api/dev-stand-access` leases a same-host public port to the current
session user for a Kanban dev stand. Set `VC_STAND_PROXY_PORTS=8790-8794` to
enable the pool; an empty value disables it. Every shown Make stand (bound,
library, local or external) holds one port per lease for up to an hour of
idleness; Make releases leases of deleted or hidden stands (`userStand {op:'release'}`),
but conversations with several numbered stands still need more ports than five.
For development stands use a 40-port range that no other local service listens on
(for example `VC_STAND_PROXY_PORTS=28850-28889`; Core reserves the whole range, so a
stand can never target a port inside it, and a busy port is skipped). The range may
span at most 1001 ports; published ports and firewall rules must cover it. `VC_STAND_PROXY_PUBLIC_HOST` is an
optional hostname override, otherwise Core uses the access request's Host
(without its original port). Keep this hostname equal to the browser's Core
hostname so its session cookie reaches the listener.

Stand cookie prefixes survive Core restarts when the existing session signing
secret and lease identity are preserved. Core uses its persistent session secret
for the lease-key HMAC; no additional environment secret is required. Listener
port reassignment does not change the cookie namespace. Secret rotation does.
See [stand proxy cookie identity](server-internals.md#dev-stand-access-proxy).

`VC_STAND_PROXY_PUBLIC_SCHEME` accepts `http` or `https`; by default it follows
the protocol of `VC_PUBLIC_URL`, falling back to `http` when that URL is absent.
Make previews and inspector script tags preserve this lease origin, including
behind TLS termination. Matching HTTPS Origin headers are rewritten to the
HTTP loopback gateway origin just like HTTP lease origins.

The optional `deploy/docker-compose.yml` overlay publishes the same host and
container range on `caddy`, only exposes it internally on `voicechat`, and
forwards the proxy configuration variables to Core. The root `Caddyfile` serves
ports 8790–8794 with `tls internal` and forwards each to the same Core port:

```sh
VC_STAND_PROXY_PORTS=8790-8794 docker compose -f docker-compose.yml -f deploy/docker-compose.yml up -d
```

Omit the overlay when the range is empty: the base Compose configuration and its
published ports stay unchanged. Compose does not support an optional empty
`ports` sequence entry, so the overlay requires a nonempty range explicitly.
The stand UI reads `vc_csrf` from `document.cookie`, where it finds Core's own
token (cookies are per host), so the proxy replaces `x-vc-csrf` with the stand's
renamed csrf cookie; otherwise every mutation inside the stand fails with 403.
Listeners bind only while leased and expire after one idle hour. The stand
gateway itself stays on its machine; Core reaches its loopback port through the
agent connection, including when Machines runs as a separate service.

Operator commissioning is separate from code delivery: publish/open the chosen
range and verify browser login, SSE and WebSocket through the actual same-host
address. Core listeners serve HTTP inside Compose; Caddy terminates HTTPS on
the published ports to preserve Secure session cookies and avoid mixed content.
Clients must trust Caddy's internal CA. Keep the configured pool aligned with
the Caddy lease site addresses when changing the default range.

Stand deliveries: `VC_STAND_DELIVERY_PROJECTS` (JSON `{projectId: {url, token}}`) is passed from `.env` to the
`voicechat` service by `docker-compose.yml`; the coordinator must listen on an address reachable from the
production host (private link `10.77.0.2:8798`).

## Published Make 1.8.1 pin (2026-10-19)

Core pins Make 1.8.1 at `4a76ceb026842e4d654d0172b14b649e44a4434d` in the tools lock and
Compose image. This owner release completed in the interrupted release train;
its GitHub release and image provenance were verified before updating the pin.
The subsequent train releases the remaining owners without republishing Make.

<!-- release-pin:playwright-reader-1.2.6 -->
- Playwright Reader 1.2.6: verified API and browser images at `c5642e5ffb708e71da63dc9132c8313e249cd069`.

<!-- release-train:f94b5d1f-cba0-40c8-a46d-905613411854 -->
- sislex/webreader: 1.3.2
- sislex/image-studio: 1.1.3
- sislex/identity: 1.5.1
- sislex/sislexa-kanban: 0.2.42

<!-- release-train:0e091d1f-17fa-431c-9aad-2af913d0d697 -->

<!-- release-train:f778e0ae-afbb-414b-8fd5-c91272d54d23 -->
- sislex/sislexa-kanban: 0.2.43

<!-- release-train:eb1a80aa-d8cd-45ca-bfee-ae55a0b3ee76 -->
- sislex/sislexa-kanban: 0.2.44

<!-- release-train:0e3c61c0-0ec7-4479-afb8-1f2cef3e3a5c -->
- sislex/make: 1.8.2
- sislex/sislexa-kanban: 0.2.45

<!-- release-train:6b611f55-d658-468c-9238-725e430804a4 -->
- sislex/sislexa-kanban: 0.2.46

<!-- release-train:3f7314f6-67ef-4810-a2da-99473f62f3d7 -->
- sislex/sislexa-kanban: 0.2.47

<!-- release-train:65446cd4-9c6d-417f-a3c9-88a0ab94b700 -->
- sislex/make: 1.8.3
- sislex/image-studio: 1.1.4
- sislex/voice: 1.1.1
- sislex/sislexa-kanban: 0.2.48

<!-- release-train:c6077abb-5f8d-404f-b078-6c33ffa974df -->
- sislex/sislexa-kanban: 0.2.49

<!-- release-train:0348163b-5198-438a-8f44-1ba988e89941 -->
- sislex/sislexa-kanban: 0.2.50

<!-- release-train:26e9a829-e0ac-4eb2-966b-8502b3e339cd -->
- sislex/sislexa-kanban: 0.2.51

<!-- release-train:9368cd51-13a3-49cc-b9b4-70d50694bdd8 -->
- sislex/sislexa-kanban: 0.2.52

<!-- release-train:8247f9e7-3198-40e6-92df-94caa6365e7c -->
- sislex/make: 1.8.4
- sislex/sislexa-kanban: 0.2.54

<!-- release-train:d66a749b-74f2-47a9-b11d-b2de98e84523 -->
- sislex/sislexa-kanban: 0.2.55

<!-- release-train:32212279-576e-468f-8fe5-48ccbe0bc7ab -->
- sislex/webreader: 1.3.5

<!-- release-train:e0dce216-35c4-4bbc-a8ff-5eb263aae7a7 -->
- sislex/make: 1.8.5
- sislex/playwrightreader: 1.2.7
- sislex/webreader: 1.3.6
- sislex/image-studio: 1.1.5
- sislex/voice: 1.1.2
- sislex/sislexa-kanban: 0.2.56

<!-- release-train:6a4f9587-adf7-4c41-bcbe-977f1b58a654 -->
- sislex/make: 1.8.6

<!-- release-train:0a23378c-2a9c-479f-bf55-87b7f59f3d2f -->
- sislex/sislexa-kanban: 0.2.57

<!-- release-train:d6553d43-8e3a-4ece-886b-49ada2097bcc -->
- sislex/sislexa-kanban: 0.2.58

<!-- release-train:c239220b-3cd3-47c8-90a8-729dbc5f52a9 -->
- sislex/sislexa-kanban: 0.2.59

<!-- release-train:c54cf5b6-560c-431a-b53a-24ab53cda839 -->
- sislex/make: 1.8.7

<!-- release-train:140173b4-5e11-4436-99b9-3f9f8cd6697d -->
- sislex/sislexa-kanban: 0.2.60

<!-- release-train:e3e06576-37db-473b-8af6-cb573bb0a4e4 -->
- sislex/make: 1.8.8
- sislex/sislexa-kanban: 0.2.61

<!-- release-train:707d5c7b-14f8-44d8-b6dc-dd2f25950309 -->
- sislex/sislexa-kanban: 0.2.62

<!-- release-train:df16a8b0-ccbb-41b2-b4c6-19a2d531c60a -->
- sislex/make: 1.8.9
- sislex/sislexa-kanban: 0.2.63

<!-- release-train:5e11a4ef-fa41-4f4a-b932-3221178708ee -->
- sislex/make: 1.8.10

<!-- release-train:d2736740-699f-436e-869f-a2b9ac2f38ed -->
- sislex/make: 1.8.12

<!-- release-train:0c9ee327-ed7c-4056-9c5c-63426f7117f4 -->
- sislex/sislexa-kanban: 0.2.64

<!-- release-train:88f3b8d7-adad-496a-8bf0-aa4eb0cad550 -->
- sislex/make: 1.8.13

<!-- release-train:5436e4fd-d581-44d2-97a1-77ea3518b8cd -->
- sislex/make: 1.8.20

<!-- release-train:e7555569-5dfd-48ed-b1e6-75f3b1a96be4 -->
- sislex/make: 1.8.21

<!-- release-train:503e21c3-673d-44dd-a5e8-9c75761c5912 -->
- sislex/make: 1.8.22

<!-- release-train:6139415b-cb52-44ed-8c8d-e2ac58c4b28e -->
- sislex/image-studio: 1.1.6

<!-- release-train:34a4cd09-cb9c-4096-a532-1b00863b4297 -->
- sislex/make: 1.8.23


## Public minimal build (sislexa.by)

`https://sislexa.by` runs on s1 since 2026-12-30: Compose project `sislexa-public`,
files in `/root/.sislexa/public/{deploy,state}`, prebuilt images (no builds on the host).
Registration stays off (`signup.enabled=0`) until mail and a model key are configured.
On Linux the services (uid 1000) must own their private state files, or all of them
restart with `EACCES /run/sislexa/config.json`; `giveFilesToServices` in
`scripts/public-build.mjs` does this before every `up`. `.env` stays with root.

`VC_CHAT_TEXT_ONLY=true` prohibits workspace tools but permits the conversation's
read-only Storage tools. With `VC_CHAT_MODEL_API=true`, these use the application's
existing live tool transit; without transit, visual input fallback requires the
executor's per-provider `inputImages` health capability. Make retains its text
file protocol and does not enter the Chat attachment path. See
[Core file storage](server-internals.md#core-file-storage) for limits and preview
support. A native stand must restart Core to pick up this behavior.


For a dedicated native development state only, add `--studio-dev` to
`public:dev` with a loopback PUBLIC_URL. This enables embedded Make, adds
make.use to the development standard tariff and disables VC_CHAT_TEXT_ONLY.
No project access or Kanban process is provisioned. The default composition
is unchanged. After restart check /api/studio/status as the test user.
services.make and permissions.make must both be true. Model tool transit
also needs the upstream token grant. A ready transport does not prove a
model invoked a tool. Studio can arm and consume a three-minute, one-use
History receipt for a fresh owned marker chat via POST /api/studio/probe.
Direct transport probes do not count as model calls.

Native `public:dev` starts Core with `npx tsx src/index.ts` from `apps/server`,
without watch mode (`scripts/public-build.mjs`, `startDev`). Changes to Core or
shared TypeScript require a process restart; Vite updating Core UI does not restart
Core. This differs from the Docker live-source supervisor described below.
Use `public:dev:stop` and `public:dev` with the same state and workspace to restart
the native development composition. Verify behavior through the actual browser
target after restart; stand metadata alone does not establish which process serves it.

Minimal, public builds and local stands share `scripts/sislexa-paths.mjs`: the root is
resolved from trimmed `SISLEXA_HOME`, default `~/.sislexa`, with working copies in
`<root>/dev` and stand runner settings in `<root>/config/dev-stand/runner.env`.
If `<root>/dev` is absent and `~/sislexa-dev` exists, that existing workspace is used
with one warning per invocation. Resolution creates no directories or compatibility
symlinks; new workspaces use the new root. An existing new workspace always wins.
Explicit `--workspace` takes precedence; local stands prefer `SISLEXA_STAND_SOURCES`,
then the shared root (`SISLEXA_STAND_SHARE` or saved mode), then the default workspace.
In `scripts/minimal.mjs`, `workspaceOf` accepts both `--workspace <path>` and
`--workspace=<path>`; without either form it calls the shared resolver. Minimal resolves
this once, uses it for component preparation and model API defaults, and forwards the
normalized `--workspace <path>` pair to public-build, so the child does not resolve or
warn about the legacy path a second time.

Windows initialization accepts drive and UNC paths for host credentials and protects the new
component directory with an inheritable private Windows ACL. Container configuration paths use
`posix.join` and remain `/run/sislexa/...` on Windows hosts. Native installation and ACL tests
cover this preparation; successful preparation does not prove that the Docker services are ready.
The pinned private GHCR images require Docker registry authentication before Compose can pull them.

Core's `.npmrc` sets `allow-remote=all` for pinned owner archives, including
workspace dependencies. Minimal passes `--allow-remote=all` to `npm ci` in both Core
and component working copies, even if a component has no `.npmrc`. Core's
`package.json` explicitly allows install scripts for `better-sqlite3`, `esbuild`,
`electron` and `fsevents` on npm 12.

When launched through a Windows directory junction or a symlink, `scripts/minimal.mjs`
normalizes both `process.argv[1]` and the module URL with `realpathSync.native` before
recognizing the entry point, so differing logical and physical paths still run the CLI
exactly once. A missing path or either failed real-path lookup is treated as an import,
not as an entry point, so imports stay silent. `npm run minimal:status` prints the stand
state through either path.
`npm run minimal:dev:keep` passes `--keep-branches` to skip synchronization of
Core and existing component working copies.

`minimal:stop` and `minimal:status` return before Git checks, synchronization or
installation. They invoke `public-build.mjs` with plain Node, without the `tsx`
loader, so missing or damaged `node_modules` does not prevent recovery. Status
checks the selected dev supervisor PID. Only the unnamed command also checks
Compose `ps` when Docker is available.
Dev startup calls `assertDevAvailable` before Git or `npm ci`; a live supervisor
or occupied port refuses startup with instructions to stop the existing stand.
Use the same `--state` for startup, status and stop.

For a second stand, run `node scripts/minimal.mjs dev --instance accept --workspace /path/to/dev-clones`.
The flag overrides `MINIMAL_INSTANCE`. Without explicit `--state`, the name selects
`.public/dev-accept` instead of `.public/dev`, isolating databases, test accounts,
credentials, logs and PID. Named status and stop skip Docker and target only this
supervisor. Use the same name for both commands. The discovery record is
`~/.sislexa/run/minimal-stand-accept.json`.

`--port-offset N` shifts all six native ports, including availability checks,
health probes and the UI proxy. It defaults to 1000 for named stands (UI
`http://localhost:30273` for accept) and zero otherwise. Changing the offset
updates the saved public and Storage URLs and component dependency addresses.
The unnamed stand retains Core/UI/Identity/Billing/Storage/node ports
29787/29273/29798/29800/29899/29895 and `.public/dev`; an unnamed stop does not
target named supervisors. Port and state resolution is centralized in `devConfig`
in `scripts/public-build.mjs` and is shared by start, status and stop.

`npm run minimal:stop:all` is the dev-only recovery command. It first stops the
supervisor, then terminates remaining TCP listeners on the six `DEV_PORTS` from
`public-build.mjs`, including orphaned processes. Windows uses PowerShell and
`taskkill /T`; Linux/macOS require `lsof`. Remaining listeners are force-stopped
after a grace period; success is reported only after IPv4/IPv6 port probes pass.
It preserves data and does not stop Docker. `--state <directory>` selects the
supervisor state, while the reserved dev port set remains fixed. Any process
occupying those reserved ports is stopped, even if started outside minimal.
Parser and termination tests: `npm run test:minimal-stop`.


The dev stand can keep files in an existing storage service instead of starting its own: put
`PUBLIC_STORAGE_EXTERNAL_URL`, `PUBLIC_STORAGE_EXTERNAL_NODES` (JSON list of `id`, `url`, `tokenFile`),
`PUBLIC_STORAGE_EXTERNAL_SERVICE_TOKEN_FILE` and `PUBLIC_STORAGE_EXTERNAL_APP_TOKEN_FILE` into the state `.env`
(`externalStorage` in `scripts/public-build.mjs`). The local `storage-node`, `storage-web` and `storage` processes are then
not started and Core points at the external service; users and the database stay local, so stand users with the same
ids as users of that service see their files. Incomplete settings stop the start with a message.

One-command entry (`scripts/minimal.mjs`, plain Node so it runs before `npm ci`): `npm run minimal:dev`
(prepares Core dependencies, clones missing Identity/Billing/Storage/Core UI working copies from `dev`
into the workspace, installs them, builds Identity login/account UI, then `public:dev`), `npm run minimal:prod` (checks Docker, then
`public:docker`) and `npm run minimal:stop` (`public:dev:stop` plus `docker-stop`, which keeps volumes). `minimal:dev` always runs from the `dev`
branch: `syncToDev` switches this repository and each component copy to `dev` (or a detached
`origin/dev` when `dev` is checked out in another worktree), fast-forwards it, reinstalls on a lock
change and stops on uncommitted changes outside `dev`. Use `npm run minimal:dev -- --keep-branches`
to skip synchronization; without the `--` separator npm may consume the flag.
Explicit `--model-api-*` options or `SISLEXA_MODEL_API_*` environment variables take precedence.
Otherwise the credentials live in the project root `.env` (`SISLEXA_CORE_URL`, `SISLEXA_TOKEN` or
`SISLEXA_MODEL_API_TOKEN`), and `ensureCredentials` runs first on every `minimal:dev`/`minimal:prod`:
it prints the address from `.env`, says that the token is set without showing it, and in a console
asks for whichever is missing (the token without echo) and saves the answers there (mode 600). The
address question suggests the one of the previous start or the production Core; Enter on the token
question keeps the token an earlier start saved in the state. Without a console (a service, CI)
nothing is asked. `withModelApi` then uses the project `.env` token when present (it wins over the
state copy, so editing `.env` is enough to replace a token), else the saved state token (with the
`.env` address when given), else the workspace thin client `.env`
(`<workspace>/sislexa-core-ui/apps/thin-client/server/.env`). `<workspace>/env/prod-caddy-root.crt`,
when present, is passed as the Core's private certificate.
**Thin client from this repository.** `npm run thin` (`scripts/thin.mjs docker`), `npm run thin:dev`
and `npm run thin:stop` start the Core UI repository's thin client (`apps/thin-client`) without any
manual set-up: the script asks for `SISLEXA_CORE_URL` and `SISLEXA_TOKEN` when the project `.env`
lacks them (the same `ensureCredentials`, with `modelApi: false` — no `SISLEXA_MODEL_API_*`
shortcuts, no stand state fallback), resolves the Core's root certificate (`ensureCertificate`:
`SISLEXA_CORE_CA` from the environment or `.env`; else a probe of `<Core>/api/health`, and for an
untrusted certificate `<workspace>/env/prod-caddy-root.crt` or `$SISLEXA_HOME/env/prod-caddy-root.crt`
when one verifies the Core; else a console question whose answer is saved as `SISLEXA_CORE_CA`; without
a console it stops with that instruction), clones the Core UI into `<workspace>/sislexa-core-ui` when
missing, and runs it. Docker mode writes only the two client values to `.public/thin/.env` and calls
the Core UI's `apps/thin-client/docker.sh` with `THIN_ENV`/`THIN_CA` (image of the Core UI version the
Core runs, port 5280, `THIN_PORT` overrides); it needs `sh` (Git Bash on Windows). Dev mode switches the
copy to `dev` (`--keep-branches` skips), installs dependencies and runs `npm run dev -w
@sislexa/thin-client` with the values in the process environment (port 5273).
Both minimal modes pass `--require-model-api`: missing credentials stop startup with token setup
instructions instead of silently selecting an ordinary runner. `applyModelApi` reuses the saved
API token and URL when no replacement token is supplied, retaining the saved certificate. `minimal` also passes `--test-users`: after start `testUsersScript` runs inside Identity (dev: `node --import tsx` in the working copy on `<state>/data/identity/identity.db`; Docker: `compose exec identity` on its Postgres) and ensures `admin` and `user` (role developer) with password `123` (`--test-users-password`). Stands use their own databases, never production. Models can use a production
full-access token instead of an LLM runner: `--model-api-token-file` (bare token or a thin client `.env`
with `SISLEXA_TOKEN`/`SISLEXA_CORE_URL`) and `--model-api-ca` make `applyModelApi` write
`PUBLIC_RUNNER_URL=<Core>/api/model-runner`, `PUBLIC_RUNNER_TOKEN`, `PUBLIC_CHAT_MODEL_API=true` and
`PUBLIC_MODEL_API_CA_PATH` into the state `.env`; Core gets `VC_CHAT_MODEL_API` and `NODE_EXTRA_CA_CERTS`.
Before starting services, `minimal:dev` runs `npm run build:ui` in the workspace Identity copy on every invocation (also with `--detach` and `--keep-branches`). This rebuilds both login and account pages after source changes, even when dependencies are unchanged. A failed build or a missing `apps/login/dist/index.html` or `apps/account/dist/index.html` stops startup with an Identity-specific error. Direct `public:dev` callers must still prepare Identity assets themselves.

`public-build.mjs` is cross-platform: npm/npx run through a shell on Windows, service trees stop through
`taskkill /T` there instead of POSIX process groups, and child windows are hidden.

`deploy/public/` is a separate, self-contained installation for open registration: Core with
`VC_APPLICATIONS=chat,identity,storage=<public files host>`, `VC_CHAT_TEXT_ONLY=true` and
`VC_CHAT_REQUIRE_BILLING=true`, Identity and Billing from pinned owner images, the
`sislex/storage` service plus one `file-storage-node`, one Postgres for Core and Identity, and Caddy
with automatic certificates for `PUBLIC_DOMAIN`, `www.` and `files.`. `scripts/public-build.mjs`
holds the shared defaults (Codex `gpt-6.1-terra`/`gpt-5.6-luna`, $0.10 daily limit per user in
`Europe/Minsk`, 50 MB storage quota) and four commands: `npm run public:install` (state directory
with secrets, component tokens for `core,identity,billing` only — `component-installation.mjs
--applications` — and storage credentials), `public:docker` (Compose project, then `app_config`
`signup.enabled=1`, `signup.role=developer` and the `standard` tariff narrowed to `chat.use`),
`public:docker:down` (removes volumes) and `public:dev` (the same services from working copies on
default ports 29787/29273/29798/29800/29899/29895 with SQLite).
The dev supervisor waits for Core at `http://127.0.0.1:29787/api/health` and Identity
at `http://127.0.0.1:29798/v1/health` before continuing. Core does not expose `/healthz`;
using that path prevents the supervisor from reaching the Core UI startup step.

Live stand (default of `public:docker -- --from-dev`): Core, Identity, Billing, storage and the storage
node keep their images and run the sources of the working copies mounted read-only from the
generated `<state>/compose.live.yml` (`src` directories only) under `<state>/live-run.sh`, a small
supervisor that polls the sources and restarts the process after the old one exited (`tsx watch` and
`node --watch` restart before the old process is gone, and Core/Identity then fail on the SQLite
component token registry with «Component credentials require private owner-controlled storage»).
A source change restarts a service in about 1-3 s. Images are rebuilt only when the `package-lock.json`
baked into an image differs from the working copy's. `npm run public:update` fast-forwards the five
copies (Core, Core UI, Identity, Billing, storage) to `origin/dev`, runs `npm install` where the lock moved,
rebuilds the Core UI bundle (about 50 s, `tsc` + Vite) only when the Core UI or Identity commit moved,
and waits for `/healthz` (no-change run about 12 s). `--from-dev --build` keeps the earlier behaviour
(images built from the copies, minutes). The probe path is `/healthz`; `/api/health` answers 404 on the
public stand.

Test stand variants: `public:docker -- --from-dev --build` builds the Core UI bundle (`npm run -w
@voicechat/web build`) and the Identity, Billing and storage images from the dev working copies under
`--workspace` (default `$SISLEXA_HOME/dev`, or `~/.sislexa/dev`) and adds `deploy/public/compose.from-dev.yml` (Core serves the
bundle through `VC_WEB_DIR`); the choice is stored in `<state>/from-dev.json` and kept by later runs
until `--pinned`. `public:dev -- --detach` starts the dev supervisor in its own session (pid in
`<state>/dev.pid`, log `dev-supervisor.log`) and `public:dev:stop` stops it with all service process
groups. Foreground starts also claim `<state>/dev.pid`, so `minimal:stop` can stop either mode;
start and stop must use the same `--state`. The supervisor cleans up its own PID and service
process groups on exit, startup failure or a child failure. Windows uses `taskkill /T /F` for
nested npm/tsx/Vite/esbuild processes. Before preparing minimal dev sources or starting public
dev services, `assertDevAvailable` rejects a live supervisor or any occupied `DEV_PORTS` port
on `127.0.0.1` and `::1` (unavailable IPv6 is tolerated). Port conflicts identify the service,
port, address and instance name when set. The existing stand keeps running. Native Core startup probes `/api/health`.

Facts this build depends on:
- Identity signs the sessions Core verifies, so Core's `session.secret` must equal Identity's
  `IDENTITY_SESSION_SECRET_FILE`; otherwise billing has no session for the user and every turn
  stops with «Для запуска очереди нужно восстановить исходную сессию входа».
- Component peers check each other's release metadata: Core must report its release version
  (newest `release/0.1.*` branch) and a 40-hex commit, Identity needs Core ≥ 0.1.315.
- External application URLs must be HTTPS or loopback HTTP, so the storage application gets its own
  `files.` host.
- Chat attachments go to file storage when the user's plan has no `machines.use`
  (`chatFilesUseStorage`).
- Billing saves the daily policy on first start. `npm run public:limit -- --usd <dollars>`
  (`--mode dev`, `--time-zone`) changes the saved `.env` and Billing's stored
  `daily_admission_policy` together and restarts Billing; Billing #15 adds
  `BILLING_DAILY_POLICY_REPLACE=1` (set by the public build) so newer images replace the policy
  from the setting on their own.
- Storage reads Core's Identity credential straight from Core's outgoing directory, and the
  rotation restarts every container of the project that mounts a renewed outgoing directory,
  so a rotated token reaches storage without a copy. Mount sources are compared as resolved host
  paths without Docker Desktop's `/host_mnt` prefix.
- A storage failure the service does not classify reaches the browser as `storage_unavailable`
  with the service message; `node_unavailable` is only the service's own node report. A queue
  held for the previous answer's cost carries `pauseReason: 'accounting'` in `claude.queue`.
- `scripts/prod/component-rotation.sh --project <compose project>` keeps two installations on one
  host apart.
- The storage service needs its own Postgres database (`storage`, created by
  `deploy/public/postgres-init.sql`): Core creates its embedded `storage_spaces` and related tables
  even with `VC_FILE_STORAGE_MODE=remote`, and the service's tables of the same name have another
  layout (`column "kind" does not exist`).
- A public chat turn is settled after the reply; while its operation is pending the next queued turn
  waits (queue paused). `ChatAccounting` reports `onUserSettled`, and the turn manager resumes only
  queues it held for that billed subject (`resumeAfterAccounting`); a queue paused by «Стоп» or an
  error still needs an explicit resume.

The public build starts new ordinary conversations in Chat (`VC_DEFAULT_ASSISTANT_MODE=chat`; Make and
reader conversations keep their own mode) and points `VC_KB_ROOT` at the empty `deploy/public/kb`, so the
internal Sislexa knowledge base is neither listed nor injected for public users.

<!-- release-train:bc72462c-a9d0-44c4-98e9-0cb48bfcf07d -->
- sislex/make: 1.8.24

<!-- release-train:c5b1b253-262c-40e1-b9ea-d274fe7a952f -->
- sislex/make: 1.8.25

<!-- release-train:935a5895-b79c-4b15-a38c-7df0980412f5 -->
- sislex/make: 1.8.26

<!-- release-train:afaf1ffa-fe02-49c9-be1e-c7bbc838f08d -->
- sislex/make: 1.8.27

<!-- release-train:490da406-8410-4a21-8870-dd5e779a1d1e -->
- sislex/make: 1.8.28

<!-- release-train:bd7f5707-527b-41d0-94a0-3dd30c9e65fe -->
- sislex/make: 1.8.29

<!-- release-train:f6beff01-5e02-4525-b260-da89e2b50500 -->
- sislex/make: 1.8.30

<!-- release-train:39ead8f0-85fb-470f-ab02-abc8bce400cc -->
- sislex/make: 1.8.31

<!-- release-train:6e5bc18d-9f24-4097-b957-8d65a0265bda -->
- sislex/make: 1.8.32

<!-- release-train:8bd1a198-43c0-4846-9525-7bc7eaf259db -->
- sislex/make: 1.8.33
- sislex/playwrightreader: 1.2.9

<!-- release-train:1f0e6139-d294-4398-8008-cddbe838ae5a -->
- sislex/sislexa-kanban: 0.2.65

<!-- release-train:b5384519-0253-472a-afcc-807115300364 -->
- sislex/sislexa-kanban: 0.2.66

<!-- release-train:4a7035ad-f2ac-469c-9922-a714aee2b5e9 -->
- sislex/make: 1.8.34
- sislex/playwrightreader: 1.2.10
- sislex/sislexa-kanban: 0.2.67

<!-- release-train:bd003895-b406-4f6b-bfda-ff8aff8fbc28 -->
- sislex/sislexa-kanban: 0.2.68

<!-- release-train:53f7fb21-84c5-4d6b-9c08-a4ae4b1b4bb2 -->
- sislex/sislexa-kanban: 0.2.69

<!-- release-train:0bdfc945-df3d-4f36-8283-aa67035a9311 -->
- sislex/sislexa-kanban: 0.2.70

<!-- release-train:594944b4-f1b0-4714-b6c7-6a2de51fc860 -->
- sislex/sislexa-kanban: 0.2.71

<!-- release-train:5a798b73-766c-4fb1-a64b-bb0419182977 -->
- sislex/sislexa-kanban: 0.2.72

<!-- release-train:8996345c-2dbe-462e-abc3-691aaf9d4ad1 -->
- sislex/sislexa-kanban: 0.2.73

<!-- release-train:2f118884-8ce3-4635-9283-487513bf9d38 -->
- sislex/sislexa-kanban: 0.2.74

<!-- release-train:65f46bf0-8584-4e19-90fa-b06cd08838f1 -->
- sislex/sislexa-kanban: 0.2.75

<!-- release-train:56bf2af4-9cb6-4017-a56c-fe7832675468 -->
- sislex/sislexa-kanban: 0.2.76

<!-- release-train:eaedb365-4e7f-4b01-8676-6238f7bcfbe9 -->
- sislex/sislexa-kanban: 0.2.77

<!-- release-train:c4e49614-92b9-462b-9611-1006a47c0844 -->
- sislex/sislexa-kanban: 0.2.78

<!-- release-train:b2f69eef-076f-4576-b895-458fa50ea63d -->
- sislex/sislexa-kanban: 0.2.79

<!-- release-train:6223b5c7-c143-4cbe-b489-820236dd7953 -->
- sislex/sislexa-kanban: 0.2.80

<!-- release-train:d40d7e1a-4f17-4b87-8f04-52c1abce57d8 -->
- sislex/sislexa-kanban: 0.2.81

<!-- release-train:e842c3bb-6704-4e11-ba13-4747059fdcbb -->
- sislex/sislexa-kanban: 0.2.82

<!-- release-train:0453fe27-37c4-41ef-9304-d28d25faed0a -->
- sislex/sislexa-kanban: 0.2.83

<!-- release-train:0377dbfa-8ab1-42b0-9d7e-fe2593f1f346 -->

<!-- release-train:48329415-6d8a-4843-a3d4-afd6ed7dfd81 -->

<!-- release-train:1def296f-58a3-475c-8e86-31623cfd7c4f -->

<!-- release-train:023ec527-ac71-4381-aa70-af71d79b5597 -->
- sislex/make: 1.8.35

<!-- release-train:2b16395c-87f0-4e24-8e20-70b63984b677 -->

<!-- release-train:42c25135-9230-4b2c-99c8-f841581bdac8 -->
- sislex/make: 1.8.36

<!-- release-train:e333e68b-60c0-4eef-800a-10d7af1a0497 -->
- sislex/make: 1.8.37
- sislex/playwrightreader: 1.2.11
- sislex/sislexa-kanban: 0.2.84

<!-- release-train:59f80e94-2cc7-4b37-ac86-e9da19c55cfc -->

<!-- release-train:bd962cd6-5348-4c35-893b-000a21721622 -->
- sislex/make: 1.8.38

<!-- release-train:28d75f09-a5f8-4af9-a482-a6cbe9436da3 -->

<!-- release-train:64e8859c-7f25-4672-9131-bdf8bbb09cdc -->

<!-- release-train:4d7b3c11-e139-4ec4-9596-400815f21d5b -->

<!-- release-train:b115e02e-c207-4cb6-9724-6a678749c1fb -->
- sislex/make: 1.8.39

<!-- release-train:4909dfa9-f71b-4587-abce-ba5f91eeefe4 -->

<!-- release-train:1cd02d51-e821-450c-8e1a-e47cb6f4edcf -->
- sislex/make: 1.8.40

<!-- release-train:b237f647-ea05-4fd1-8ad9-2a826252d6c7 -->

<!-- release-train:19281492-13c4-4af8-992a-b3021a083057 -->
- sislex/make: 1.8.41
- sislex/sislexa-kanban: 0.2.85

<!-- release-train:a902829f-bf99-49f8-a5ae-9256678e46db -->

<!-- release-train:de1a6ecc-f1c4-4a6a-adfe-44d614181a5e -->

<!-- release-train:6a3eddb1-af01-450d-a790-8c5328c0df8f -->

<!-- release-train:039a0279-9c99-4acb-bb1e-6f38d41a9db6 -->
- sislex/sislexa-kanban: 0.2.86

<!-- release-train:ac0da3dc-5865-483a-912b-14025d23e3ef -->

<!-- release-train:67943991-c3ff-44e9-a73a-c5aef6d76234 -->

**Speech in the minimal build.** Off by default (`VC_*_RUNNER_URL` empty, tariff `standard` grants only
`chat.use`). `scripts/public-build.mjs` turns a kind on when the state `.env` holds both
`PUBLIC_STT_RUNNER_URL`/`PUBLIC_STT_RUNNER_TOKEN` or `PUBLIC_TTS_RUNNER_URL`/`PUBLIC_TTS_RUNNER_TOKEN`:
`speechEnvironment` passes them to Core (dev mode and `deploy/public/docker-compose.yml`) and `configureSql`
adds `voice.stt` / `voice.tts` to the tariff. Without the tariff capability the UI reports the feature as
denied by the tariff even with a healthy runner. Details: `deploy/public/README.md` «Speech (optional)».

<!-- release-train:30575c2f-d644-4ae9-9b67-3d519c8613f6 -->

<!-- release-train:b15e41e5-9260-48c2-8b0d-7f0940befcdc -->
- sislex/sislexa-kanban: 0.2.87

<!-- release-train:62792406-db58-4495-b404-1a7263ca1249 -->
- sislex/sislexa-kanban: 0.2.88

<!-- release-train:bd2e6578-4470-49ea-8ff6-9dd8e5df9fe6 -->
- sislex/sislexa-kanban: 0.2.89

<!-- release-train:2b66e5ba-a6ae-4b64-aba0-14632405535a -->
- sislex/make: 1.8.42
- sislex/voice: 1.1.3
- sislex/sislexa-kanban: 0.2.90

<!-- release-train:b8f33a43-4686-4954-a927-1960343f1b20 -->
- sislex/playwrightreader: 1.2.12
- sislex/webreader: 1.3.7
- sislex/image-studio: 1.1.7

<!-- release-train:9e4579e4-efa2-4a63-8e80-8f773fde3a7d -->
- sislex/sislexa-kanban: 0.2.91

<!-- release-train:59f3faa1-83fd-4573-81a1-3cc561d40ede -->
- sislex/sislexa-kanban: 0.2.92

<!-- release-train:3da53d72-e28d-4669-a0f5-53fbf962e91b -->
- sislex/playwrightreader: 1.2.14
- sislex/webreader: 1.3.9
- sislex/image-studio: 1.1.9

<!-- release-train:b80cd84f-b5e5-469d-9914-3e87676d0e1e -->

<!-- release-train:f5c28c46-3791-4a0e-91d1-73fd53b93499 -->

<!-- release-train:3c9c210a-e545-453a-b67f-ed3a8e09f028 -->

<!-- release-train:ebecabfd-1c41-481e-af54-b7d553371334 -->

<!-- release-train:2f67b6dd-b202-4d7d-a5a0-6116e6f48012 -->

<!-- release-train:58750143-2486-417e-bfa1-0446389efc43 -->

<!-- release-train:b58ae292-d964-40be-a95e-dce427ca7541 -->

<!-- release-train:22af174b-22d8-494e-8a7f-92fe7d42db2c -->

<!-- release-train:b4ddfbda-337f-4d4e-bb14-40b331e386d2 -->

<!-- release-train:5fc3a4d9-8f8c-4bf8-a663-cb2e8cdefc18 -->

<!-- release-train:a5ea1b7a-1aca-46e5-8425-7b2fa91a7008 -->

<!-- release-train:c4691bcd-a632-4cdc-918e-220a28cd42dd -->

<!-- release-train:298430aa-57eb-42fc-8cf7-801c22fcf80c -->

<!-- release-train:7a1ca79c-4333-4e98-9392-923141d675d2 -->

<!-- release-train:943ed2f2-29f8-446a-9b8c-b5eacb3f1bb6 -->

<!-- release-train:63f8e81c-3f26-499b-b7e0-0bbb64f25ee1 -->

<!-- release-train:cae4025f-4fa8-4b49-b12b-93a2dda05509 -->

<!-- release-train:0f7ffaf4-3abd-44bd-83cf-02d44865e4b9 -->

<!-- release-train:42cf2008-8bfa-4a66-bdf5-a253ce0324e7 -->

<!-- release-train:34aa3e28-425b-4897-a3b6-0fbdc301b60c -->
- sislex/sislexa-kanban: 0.2.93

<!-- release-train:a32db4ff-3766-4b5c-8134-dbe1a5df3222 -->
- sislex/make: 1.8.43

<!-- release-train:3ab787d0-3cb6-4c4a-ab3c-5c972f1ab30f -->
- sislex/sislexa-kanban: 0.2.94

<!-- release-train:0da11006-b81c-47ca-9504-6fc34a864e86 -->
- sislex/sislexa-kanban: 0.2.95

<!-- release-train:318ea6a4-895d-48d8-b0c6-77616ef27fd7 -->
- sislex/sislexa-kanban: 0.2.96

<!-- release-train:aded8f11-2aea-45f2-891b-39b4400c6a45 -->

<!-- release-train:96b8b4ac-14ca-4067-868f-fcf1c59d809d -->
- sislex/make: 1.8.44
- sislex/sislexa-kanban: 0.2.97

<!-- release-train:33e11a9d-75c3-4075-ba37-2af10774a2d4 -->

<!-- release-train:83857074-7d10-4e78-85a6-bf407fdb5734 -->

<!-- release-train:0b3a0749-73f5-4dc3-9fa6-29bea8dab1e9 -->

<!-- release-train:32df2adf-7a07-46d5-bcfc-bc419b01a8a4 -->

<!-- release-train:a06cfd65-59b1-4058-b06c-d23ad48872d0 -->
- sislex/sislexa-kanban: 0.2.98

<!-- release-train:ecfb2f47-921b-4744-b730-cf4c582340d8 -->
- sislex/sislexa-kanban: 0.2.99

<!-- release-train:1fbe69d1-41b7-434d-9a7b-aa324056f684 -->
- sislex/sislexa-kanban: 0.2.100

<!-- release-train:4ad1cf9a-8cbb-4360-9167-269ee08abc5a -->

<!-- release-train:8ac07371-252d-4278-b077-c685d80f427d -->

<!-- release-train:31e6b291-e87a-420a-bd34-90f57b9c0b86 -->
- sislex/sislexa-kanban: 0.2.101

<!-- release-train:40719a58-cac2-4c83-8793-e6fdca354f0d -->
- sislex/sislexa-kanban: 0.2.102

<!-- release-train:ecbbebee-1a69-4fc2-9f45-b5589c48392c -->
- sislex/sislexa-kanban: 0.2.103

<!-- release-train:36ccb80f-9583-4bbf-90e9-7bc7b5c520bc -->
- sislex/sislexa-kanban: 0.2.104

<!-- release-train:6db37378-74c3-4c3d-a287-c81cd33a10be -->
- sislex/sislexa-kanban: 0.2.105

<!-- release-train:65aa073b-7846-44b6-9cd5-ae9092881db9 -->

<!-- release-train:8326886d-6638-4535-b198-5c989b5b975b -->
- sislex/sislexa-kanban: 0.2.106

<!-- release-train:25dbc7d1-1874-49b5-81c8-4c7cbc76623c -->

<!-- release-train:f7dc00e7-0739-4216-99e7-552a01a6d4ce -->
- sislex/sislexa-kanban: 0.2.107

<!-- release-train:6f11807b-f15e-48ab-bc98-fcd4319cf322 -->

<!-- release-train:6f06f837-7201-47ca-8505-8d1a5e2bba2c -->

<!-- release-train:409da222-74cf-47a5-9b78-c346639ac7ac -->

<!-- release-train:b0291268-ab21-457d-94ad-25b194c9cc56 -->
- sislex/sislexa-kanban: 0.2.108

<!-- release-train:1aace358-3bdf-4684-9784-710d100fa154 -->

<!-- release-train:2b6c7d08-39d5-4cee-abe0-e817e0f92214 -->
- sislex/sislexa-kanban: 0.2.109

<!-- release-train:b02e63e2-bcb4-4db5-94bb-79ccae42ad53 -->

<!-- release-train:95e56142-555f-401b-b426-1d079098c2dd -->

<!-- release-train:c53fc1b4-2946-4665-8f16-ad06046c2d4b -->

<!-- release-train:bc4e40e3-0674-4814-9642-cf1b8f287fb4 -->

<!-- release-train:f11cbab7-6558-45f9-b157-e48a6378633e -->

<!-- release-train:ce71e156-da44-4fff-aad8-60ffeffeb251 -->

<!-- release-train:ac210e94-5f6c-4344-8b7e-93ba231d0f5c -->

<!-- release-train:d6e19bcb-e1f9-4eae-9d3e-b3b6d2b3f7cd -->

<!-- release-train:ab0e0d77-d674-41e0-851e-5d359d672da7 -->

<!-- release-train:e2dd0278-2e7c-49fe-aab0-f7f533c02226 -->

<!-- release-train:50ad7967-a3ba-4b87-bbc3-56a55c436130 -->

<!-- release-train:c8ea300b-007c-46ab-89f1-1d891509e85d -->

<!-- release-train:6605a9ec-df8c-498b-b837-b183bd13662c -->

<!-- release-train:d300a6c9-a4e1-4b07-88d6-32ba409321b4 -->

<!-- release-train:541d5711-131e-4b1a-976a-984ca1094bbc -->

<!-- release-train:599d9ffb-8eed-4579-bf82-391e3630539a -->

<!-- release-train:2b324a70-5c0c-4481-ba3e-743114ab03b7 -->

<!-- release-train:c5dc4e19-f71d-4b6b-8d8b-53e306c55f6c -->

<!-- release-train:83b3a6da-3bb6-4eb5-b05a-acefcec124ac -->

<!-- release-train:daa1b2c3-9158-4e0b-b714-42f90a0f75ab -->

<!-- release-train:3b77d017-dfa6-4b37-b66a-e14544c9d048 -->
- sislex/make: 1.8.45

<!-- release-train:a1c70006-d605-4283-8991-6c4bd2f7806c -->

<!-- release-train:60e7808a-fca5-4569-8ccc-a0979ddb7f9a -->

<!-- release-train:e5267157-c390-42a6-aa6c-8380d7d65abf -->

<!-- release-train:7e66e1e5-5896-43a4-bfa4-11871421d852 -->

<!-- release-train:ff6ff17c-049c-4f8f-8f30-5daeea1e654e -->

<!-- release-train:6b979de9-e890-4429-8ccb-c5fcc807b830 -->

<!-- release-train:5e151881-c0c3-4757-948c-5770121c5857 -->

<!-- release-train:8bdacc76-d368-4d6b-9103-534baf5551dc -->

<!-- release-train:6fbe0ae2-11bd-4d02-8c75-60c3e92f79a5 -->

<!-- release-train:dd767dc6-fa44-4cc0-8d74-9c81adaf0d6d -->

<!-- release-train:ba941930-6106-4469-a6a1-46882eb2f63d -->

<!-- release-train:b0416a2f-e7e9-48ba-8b15-d53787ebda3e -->

<!-- release-train:1256c947-643b-4e3d-adb9-4e7288e60785 -->

<!-- release-train:9c07a040-220d-4699-b3e0-e6936af49343 -->

<!-- release-train:fe238618-889f-4bce-9879-8ff81ae85e3e -->
- sislex/sislexa-kanban: 0.2.110

<!-- release-train:fdea913f-ab65-4b6b-8080-8eec961a4036 -->
- sislex/make: 1.8.46
- sislex/sislexa-kanban: 0.2.111

<!-- release-train:5c54f8f0-65d9-47b1-888b-a2a7433eb006 -->
- sislex/make: 1.8.47
- sislex/sislexa-kanban: 0.2.112

<!-- release-train:38ee1944-75e4-49a4-b660-5614458bd4d1 -->

<!-- release-train:2c5c8c67-c299-40ee-9616-b66b39b6116d -->
- sislex/make: 1.8.48

<!-- release-train:fa080de9-fe06-4029-8863-df3ce04116fe -->
- sislex/sislexa-kanban: 0.2.113

<!-- release-train:8680b1dc-1ee2-46d3-999e-221299f01a30 -->

<!-- release-train:328123fb-72a3-465d-b07c-2d1666dd31d2 -->

<!-- release-train:7df01b88-48f7-446f-989c-79108c9e597d -->

<!-- release-train:3185f4e0-ac9d-4659-938e-03a45da1478e -->

<!-- release-train:7aff3069-7291-43c4-810f-5859079b19ed -->

<!-- release-train:2d50b394-ae59-4e8c-8d32-4686575210e8 -->

<!-- release-train:439fe2dc-8bb0-4a10-abd5-2fe88a4c82fd -->

<!-- release-train:c71e3801-e64a-460c-84de-753203b8e91c -->
- sislex/make: 1.8.49

<!-- release-train:b193bb1e-25ec-4d79-b5f1-0a9d7b069d90 -->

<!-- release-train:20534545-9505-4b42-a4e1-3a19dcfec7e1 -->

<!-- release-train:a2a76814-fbc7-4ee3-afbe-4e24761a15fd -->

<!-- release-train:163c08d4-5ceb-45c5-a021-57797f8cb45b -->

<!-- release-train:52a539e8-9457-4eed-8270-65f78f63e46a -->

<!-- release-train:4224584f-bc8a-4b70-9e2e-513b85ff0517 -->

<!-- release-train:660aa611-2223-498d-ac65-87109dcd1185 -->
- sislex/make: 1.8.50

<!-- release-train:3e19802d-dd5a-48b6-bb87-834eecd256dc -->

<!-- release-train:bb1ce928-a769-4c12-aadd-b187987f5b0f -->
- sislex/sislexa-kanban: 0.2.114

<!-- release-train:fb585635-2adf-445f-8eb7-258be414bf4f -->

<!-- release-train:ac21cf16-2d94-4800-bebf-2d29980d3b6c -->

<!-- release-train:8f67dd6e-422a-4875-b051-ae2629884f48 -->

<!-- release-train:3e16afc9-cf71-4321-a0aa-0369f028b4fb -->

<!-- release-train:18db4d7d-065a-4720-8c30-bfd97d6e539b -->

<!-- release-train:39a3d09a-08fd-4d9b-8bc1-0726b158f335 -->
- sislex/make: 1.8.51

<!-- release-train:5dc44af7-42f6-458d-9dd2-5d6b6d4e85af -->

<!-- release-train:5ed07148-1377-407e-a17b-bc9b63d89550 -->
- sislex/sislexa-kanban: 0.2.115

<!-- release-train:50df7224-9bff-46eb-b463-fe9dee0d38d7 -->
- sislex/sislexa-kanban: 0.2.116

<!-- release-train:d4885781-fb8c-4e60-934b-ef5cc8c742dc -->

<!-- release-train:c7b187b4-c21e-4c4f-a22c-c92220904364 -->

<!-- release-train:4635cea6-df85-4d07-a4a8-2fb6b80349ab -->

<!-- release-train:62bad612-92cf-4d49-aa2d-ea6c07f6ef5b -->

<!-- release-train:3d25b47c-eea4-4d12-9fea-9db62d101eb5 -->

<!-- release-train:353f3be2-0e0e-40f6-afb6-16c29d812a8b -->

<!-- release-train:0c95a76b-a05e-4a98-a836-71486df0bbb5 -->

<!-- release-train:3377c9dd-bf1a-4964-ab1e-ec86d88b0847 -->

<!-- release-train:f30732c2-6197-4b5e-8011-9605e302fc93 -->

<!-- release-train:e0b79edd-4eb7-4333-81c0-f5b0ccbeef47 -->

<!-- release-train:264fdf3d-e1ce-43e0-9609-997e51242d64 -->

<!-- release-train:ab85079e-22e0-4400-8e42-0247c7b13e00 -->
- sislex/sislexa-kanban: 0.2.117

<!-- release-train:9297659b-407e-4e65-a224-aea2683ad0e8 -->

<!-- release-train:aabbb655-b9d0-4f35-bca4-7985c811016c -->

<!-- release-train:9d48706e-e338-4321-abd3-c7980d966477 -->

<!-- release-train:8e4f63e4-2724-4ad9-99ec-5a51dc405e01 -->

<!-- release-train:24d98054-725b-46bb-a1b1-cd2b72348d8d -->

<!-- release-train:ae6127d4-afa2-4a8a-909a-88f2a0429729 -->
- sislex/voice: 1.1.4

<!-- release-train:0ceece79-4ba9-49d9-a63b-7f1a2f356ec7 -->

<!-- release-train:22308c1c-fd3f-4165-a301-5e9927d87b72 -->

<!-- release-train:eb485298-44fc-4749-a554-b78cc6bbce04 -->

<!-- release-train:929c211f-0597-421c-88f3-d295a6eb0e79 -->

<!-- release-train:f3fbe291-340b-425e-a45f-6e0df6a55bb1 -->

<!-- release-train:a8dca4c2-2958-4b68-837d-4e819d8c2804 -->

<!-- release-train:6b3c227b-3058-4c39-b9c4-7dc7a64c5aa0 -->

<!-- release-train:5cbbd811-6f42-43cf-9c9b-c1f82125eb48 -->

<!-- release-train:e52d4a7c-17f6-4180-96fb-62844840e5f6 -->

<!-- release-train:537c205f-6996-4d84-9ed5-89c905f842d1 -->
- sislex/sislexa-kanban: 0.2.118

<!-- release-train:b06b9382-4541-4490-aa8d-cad9cc8d0f98 -->
- sislex/sislexa-kanban: 0.2.119

<!-- release-train:e0c888fe-5e85-47ae-a6be-19d673b814eb -->

<!-- release-train:14a7fbc1-76fc-4289-aa13-7899daaf6d97 -->

<!-- release-train:b9ef3af2-959e-463f-ae9f-814d31fc753b -->
- sislex/sislexa-kanban: 0.2.120

## Studio secret encryption key

Every Core process that creates, updates or decrypts Studio secrets needs `VC_STUDIO_SECRET_KEY` set to exactly 64 hexadecimal characters (32 bytes). Keep the same value across replicas and restarts and store it separately from database backups; changing it without re-encrypting existing rows makes those secrets unreadable. The parser and cipher boundary are in `apps/server/src/studio/variables.ts`.

When the key is missing or invalid, secret creation and update return HTTP 503 with a configuration error. Ordinary Studio variables and metadata reads continue to work; secret values remain absent from REST responses.

<!-- release-train:495ccf8c-e62f-496c-b056-b8ea353a2253 -->
- sislex/make: 1.8.52

<!-- release-train:9cfcb3d4-a986-46ff-843d-e24dbf32cd8a -->

<!-- release-train:9e060733-a959-4021-9899-d1562620102b -->

<!-- release-train:0a91458c-f540-46a3-abd8-33a7dc53faf0 -->

<!-- release-train:e56f4fc7-8c69-48d5-9f60-09625f92bd0f -->

<!-- release-train:96b022ec-f67c-434b-83a8-649f7a86b249 -->

<!-- release-train:180f0dd5-278d-4ce7-9ce1-dc7f069fc9cb -->
- sislex/make: 1.8.53
- sislex/sislexa-kanban: 0.2.121

<!-- release-train:f94f1bef-fc00-4de0-9802-84be10eb5f74 -->

<!-- release-train:cf89646d-f724-45d2-a64e-11fa50da5c4f -->

<!-- release-train:9241edbf-d16b-4cf3-99ff-6f5ae6acd217 -->

<!-- release-train:51425267-dc36-44c7-9f4f-ca70f447a257 -->

<!-- release-train:1f7e1439-800b-487f-8980-db173ba47d03 -->

<!-- release-train:d0f5beee-0129-4449-a5e1-44361d301181 -->

<!-- release-train:c48609e3-983d-48fc-b452-cc11b0aac1bf -->

<!-- release-train:9bf537f9-0854-4f21-9cc1-4ad7d7958b6d -->

<!-- release-train:d9ef616f-a834-4c31-ade3-e65f0bc83445 -->

<!-- release-train:e065f925-2ef1-49c6-bfd8-e2c137064f18 -->

<!-- release-train:a186006e-8323-41e6-a5a3-447e54b8c7ac -->

<!-- release-train:de1cb106-e50a-4509-a4a6-2ced256e32d9 -->

<!-- release-train:e0148c36-1cd5-41ef-8b1f-5cc87ac3ba74 -->

<!-- release-train:b816c96f-e72c-4d93-b94b-5014d5d8278d -->

<!-- release-train:29970760-2132-42c3-b81d-420dda3e2f23 -->

<!-- release-train:4ddff0e2-2db2-41af-bd89-7cd66cfa8e33 -->

<!-- release-train:11d6e332-7a12-4258-abc7-9fd1f9c43851 -->
- sislex/webreader: 1.3.10

<!-- release-train:f2ce0f8b-1800-4c45-9db6-55619064dc23 -->
- sislex/make: 1.8.54

<!-- release-train:6f41c21c-95ff-45fd-b886-930adbe4b68c -->

<!-- release-train:7aec3e77-8002-41a0-949f-36288f45d15e -->

<!-- release-train:41701051-4cab-4500-95cd-6bffbe79c50a -->
- sislex/make: 1.8.55

<!-- release-train:fb21a63f-ebb9-4e20-89b6-47ae7a0e217e -->
- sislex/make: 1.8.56

<!-- release-train:8f0d6af7-c61f-4488-b67f-fefac7c80441 -->
- sislex/make: 1.8.57

<!-- release-train:ccdf5e9d-53dc-4e9f-9636-e6aa7a1b3dfc -->
- sislex/make: 1.8.58

<!-- release-train:1a99e54a-e286-4917-be10-c51e64e8fd7d -->

<!-- release-train:1877ec35-cb83-426a-acec-c4008086dbc9 -->
- sislex/make: 1.8.59

<!-- release-train:04b20712-6327-45c2-9b16-49bd737d65e1 -->
- sislex/webreader: 1.3.11

<!-- release-train:b4fd9739-612a-4d4c-b572-de129ba31e92 -->
- sislex/make: 1.8.60

<!-- release-train:56c2fa1a-63c3-48e6-9dc0-36c7b002f014 -->
- sislex/make: 1.8.61

<!-- release-train:1005945a-61ff-4eda-88da-f1f3c7c06784 -->
- sislex/make: 1.8.62
- sislex/webreader: 1.3.12

<!-- release-train:9efd610b-089b-4e47-976a-5f619fb2ae90 -->

<!-- release-train:83a13d07-d97d-4d0a-aa1e-786b01aaec8c -->

<!-- release-train:bbee99a7-2ee8-4315-bf96-444259a8bd18 -->

<!-- release-train:6f808186-aad2-48c1-90f7-48af04ff0c48 -->
- sislex/sislexa-kanban: 0.2.122

<!-- release-train:457c4220-bf14-42db-970d-3a27560c43d2 -->
- sislex/make: 1.8.63

<!-- release-train:1791d2a7-d700-4b8d-8922-a87e503d0bf5 -->
- sislex/webreader: 1.3.13

<!-- release-train:8ab73030-3ada-48f3-96f1-a6f93c956cfa -->

<!-- release-train:c0e79f0d-0b22-4a91-9c22-0369ab31fadc -->

<!-- release-train:87ade35e-c091-434b-b3cc-87326aca79bf -->

<!-- release-train:963ec78c-1801-43c6-bec3-088ada112126 -->

<!-- release-train:b4358b58-8e43-48d5-96ea-84aa4ac9a75e -->

<!-- release-train:ecc40da5-a47f-46e8-815f-90f0b872bdfa -->

<!-- release-train:f7e4a906-8781-42e7-bfcf-6c0307b9c2df -->

<!-- release-train:d074710b-7b16-4ead-84d3-e9c2fca171aa -->

<!-- release-train:e67e95e7-20f5-4da0-8742-a3cc8614fb84 -->

<!-- release-train:39294e9a-00a8-409a-8eca-247f9d98e866 -->

<!-- release-train:2341b6f2-421c-4559-9c85-e752f3f236ec -->

<!-- release-train:a364d82d-b374-44f9-aedc-63eb66738bad -->
- sislex/playwrightreader: 1.2.15

<!-- release-train:a5b99b5e-1894-41b7-ae0e-ac787a5f050b -->
- sislex/playwrightreader: 1.2.16
- sislex/webreader: 1.3.14

<!-- release-train:b7262a56-1d98-4fd2-9bd1-14e101e9d06f -->
- sislex/playwrightreader: 1.2.17
- sislex/webreader: 1.3.15

<!-- release-train:122c19c6-517f-481e-93c7-b897e90e0b99 -->
- sislex/make: 1.8.64
- sislex/playwrightreader: 1.2.18
- sislex/webreader: 1.3.16

<!-- release-train:1d12ee85-2a13-4df7-b810-08f6c7e6e63e -->
- sislex/make: 1.8.65
- sislex/playwrightreader: 1.2.19
- sislex/webreader: 1.3.17

<!-- release-train:5bc66abf-5760-4d5a-8481-057f007dc362 -->
- sislex/make: 1.8.66
- sislex/playwrightreader: 1.2.20
- sislex/webreader: 1.3.18

<!-- release-train:7fbc1932-fade-4fd3-a518-ad8e84608dec -->
- sislex/make: 1.8.67
- sislex/playwrightreader: 1.2.21
- sislex/webreader: 1.3.19

<!-- release-train:97254db0-2ae6-41ec-9548-1fc8e0944423 -->
- sislex/make: 1.8.68
- sislex/playwrightreader: 1.2.22
- sislex/webreader: 1.3.20

<!-- release-train:7350d9f9-dcac-4524-8c10-e1541dd0ffe6 -->
- sislex/make: 1.8.69
- sislex/playwrightreader: 1.2.23
- sislex/webreader: 1.3.21

<!-- release-train:8997b533-f431-4344-ba5b-0e39e6b97b90 -->
- sislex/make: 1.8.70
- sislex/playwrightreader: 1.2.24
- sislex/webreader: 1.3.22

<!-- release-train:a0fbb9d2-81c5-4292-90ae-f7803e9f0fdc -->
- sislex/make: 1.8.71
- sislex/playwrightreader: 1.2.25
- sislex/webreader: 1.3.23

<!-- release-train:bbc52d3a-5716-4965-9523-0f8a86dc8868 -->
- sislex/make: 1.8.72
- sislex/playwrightreader: 1.2.26
- sislex/webreader: 1.3.24

<!-- release-train:769cdb66-8924-430e-a2ec-41f608cc3fa1 -->
- sislex/make: 1.8.73
- sislex/playwrightreader: 1.2.27
- sislex/webreader: 1.3.25

<!-- release-train:d29bbe1d-0fb6-4992-b44b-7818d02822c9 -->
- sislex/make: 1.8.74
- sislex/playwrightreader: 1.2.28
- sislex/webreader: 1.3.26

<!-- release-train:742bcc1b-ea2b-44e0-86a4-ad54d67198df -->
- sislex/make: 1.8.75
- sislex/playwrightreader: 1.2.29
- sislex/webreader: 1.3.27

<!-- release-train:f2e3c3f5-4a5f-4a3e-a5ee-8d6f7e47401e -->
- sislex/make: 1.8.76
- sislex/playwrightreader: 1.2.30
- sislex/webreader: 1.3.28

<!-- release-train:2e0cd2a3-50aa-4913-85c8-0a21e496b799 -->

<!-- release-train:4ac1b7cb-4666-4cba-8f62-0075937c078e -->
- sislex/make: 1.8.77
- sislex/playwrightreader: 1.2.31
- sislex/webreader: 1.3.29

<!-- release-train:224a7126-9223-4369-b55a-a664a4f1a5b2 -->
- sislex/make: 1.8.78
- sislex/playwrightreader: 1.2.32
- sislex/webreader: 1.3.30

## Shared Identity of the public sites

`deploy/identity-public` is a separate Compose project on the production host: the Identity of sislexa.by and later
domains with its own database `identity_public`, reachable on port 8444 from the site addresses only. People
registered there do not exist for production; production accounts are checked read-only through the role
`identity_home_reader`. Each site keeps its own chats, projects, files and Make. A production release does not touch
this project. Its service is named `identity-public`: Compose publishes service names in every joined network, and the
former name `identity` sent half of the production requests to the wrong Identity (401, 2026-12-30). Statistics of shared accounts are shared too: `apps/server/src/siteUsage.ts` sends daily sums per account and
model (no texts) every five minutes to the same service, `/api/me/usage` adds `sites`, and administrators read people
of other sites at `/api/admin/users/site-usage`. It is on when `VC_SITE_USAGE_URL` and a token are set. Set-up, tokens and limits: `deploy/public/README.md`, section «Shared Identity of the public sites».

<!-- release-train:bc917ce1-90ea-43af-95c3-318fbcd3173e -->

<!-- release-train:d8bad281-1a83-478a-be83-2a1c263ff3f4 -->

<!-- release-train:d665d90f-0441-4c11-83dc-58016fde53bf -->

<!-- release-train:4ab4aa75-e890-47e0-b817-fce757fca594 -->

<!-- release-train:1c9d1c15-0468-4fd8-a790-61ab7d081f75 -->

<!-- release-train:b8a6fcc8-85d5-411b-bbc8-d710f341379d -->

<!-- release-train:3c60a6fe-c255-4be4-bb2f-1003c196aa47 -->

<!-- release-train:0b18877c-bda8-47a7-8e8f-a2eb195a7270 -->

<!-- release-train:e7942143-a89c-47d2-ac7b-c6d8adf25c71 -->

<!-- release-train:1e199794-73ec-4bb4-abbc-f7c76bf305d0 -->

<!-- release-train:d1094488-d6ca-4291-96dd-5fc2f04d1da1 -->

<!-- release-train:6978e87c-9fa8-4a68-89bf-2605b9c44728 -->

<!-- release-train:ce50f4f5-837b-4d92-8f65-ccaa1751e649 -->

<!-- release-train:e1537255-5573-4d24-9b67-5eec2931c673 -->

<!-- release-train:4b8f3fc5-3e36-4aba-a1ed-0e0f9484d32f -->

<!-- release-train:deb4a1c5-2ccc-49e5-b44f-a8602adf4927 -->

<!-- release-train:21a13b3e-73f4-4ec5-83db-2412ac02a283 -->

<!-- release-train:55f02c3f-5c9d-4917-9c3e-fcb8c012639d -->

<!-- release-train:9ae04a8a-07c1-4143-a669-5786938a32f4 -->

<!-- release-train:49a87f3c-4fa0-4e14-b9be-cccb8264562e -->

<!-- release-train:04a359ad-2335-4294-9881-fea555c2a5ef -->

<!-- release-train:fe7ccde1-e365-4f1c-81aa-3b10d61877b9 -->
- sislex/sislexa-kanban: 0.2.123

<!-- release-train:6ac081da-bdb3-4d79-9e4d-21fced1e0f8d -->
- sislex/sislexa-kanban: 0.2.124

<!-- release-train:3d299b80-2b1e-47bf-b13d-b642dc555bd5 -->

<!-- release-train:6a633b7d-08cb-43d5-9f41-220bf7decc15 -->

<!-- release-train:270a15d7-5ba6-4e58-b686-36e3c95cda5b -->

<!-- release-train:f6dc3c3f-a9d6-4c63-9c72-f01d802263cd -->

<!-- release-train:c39579b7-c6f0-4543-993d-34846854b761 -->

<!-- release-train:2dda446d-9b29-490a-9c7a-ba2cebe80e0f -->

<!-- release-train:8e456e7d-18e9-4d05-80e8-a69649ea7be8 -->
- sislex/make: 1.8.79

<!-- release-train:edb6775d-02e3-4f63-a042-43d57f0942be -->
- sislex/make: 1.8.80

<!-- release-train:584bd321-cbf1-47f5-96a8-fad785b2c1c5 -->

<!-- release-train:e367578e-b5f6-41bf-a749-f05feaa4072d -->
- sislex/make: 1.8.81

<!-- release-train:ea2ffa22-4d13-4667-b6a8-c0d6fdcd05b2 -->
- sislex/sislexa-kanban: 0.2.125

<!-- release-train:c0b95668-497c-4d79-aa8b-7512de58b304 -->
- sislex/sislexa-kanban: 0.2.126

<!-- release-train:4bf21c16-948a-44ff-a465-bc16944886a2 -->

<!-- release-train:9d511bb4-d209-46a1-be89-81ab13239dba -->
- sislex/sislexa-kanban: 0.2.127

<!-- release-train:5ecfa1ab-f341-4340-b14b-759f7141c7a8 -->
- sislex/sislexa-kanban: 0.2.128

<!-- release-train:79e44a6a-37c1-4ed9-b496-f43470786317 -->
- sislex/sislexa-kanban: 0.2.129

<!-- release-train:200f5be2-9714-45ae-973f-33ed96428b69 -->
- sislex/sislexa-kanban: 0.2.130

<!-- release-train:69a9b002-50a6-4578-bc73-37ac94a09ffb -->

<!-- release-train:5a780694-8f77-4259-9a80-1a50926be27d -->
- sislex/sislexa-kanban: 0.2.131

<!-- release-train:5aeb4b43-db22-4f62-988b-013ae39ee327 -->
- sislex/sislexa-kanban: 0.2.132

<!-- release-train:860195eb-fd9a-4a6e-a2e7-a7ae64afa922 -->
- sislex/sislexa-kanban: 0.2.133

<!-- release-train:35024b04-16c5-414f-a30b-3c92ff5fa783 -->
- sislex/sislexa-kanban: 0.2.134

<!-- release-train:8e4b3508-6290-41e9-abb9-c1884f0b59dc -->
- sislex/sislexa-kanban: 0.2.135

<!-- release-train:5d39fb44-dc7c-4de4-9b4f-1b3e35e69a46 -->

<!-- release-train:1f74c713-d010-41d2-82ac-1502a5ba4c78 -->
- sislex/sislexa-kanban: 0.2.136

<!-- release-train:a3c7ddd6-ef8d-4f4c-b858-f58c60f72eff -->
- sislex/sislexa-kanban: 0.2.137

<!-- release-train:94a5ddc6-49d3-4611-8814-24dfa08b9511 -->

<!-- release-train:93da1293-939a-4b6e-b430-dd49ea574bd0 -->
- sislex/sislexa-kanban: 0.2.138

<!-- release-train:8ff98853-7ad4-42ae-b38e-a55f7b7c344c -->
- sislex/sislexa-kanban: 0.2.139

<!-- release-train:3884fa81-ecdc-4a2e-98a8-2deec1eb173d -->
- sislex/sislexa-kanban: 0.2.140

<!-- release-train:70bba1d5-766a-464e-87fa-d154a2ca2bbe -->
- sislex/sislexa-kanban: 0.2.141

<!-- release-train:c9a098fc-8fae-4ad6-b78b-39939b5d38f8 -->
- sislex/sislexa-kanban: 0.2.142

<!-- release-train:9b46873d-5509-408d-b8a0-6149f19d873e -->
- sislex/sislexa-kanban: 0.2.143

<!-- release-train:83fc10f3-0921-4777-8040-ef4ac4d37955 -->

<!-- release-train:52787069-2a33-4c7a-830f-b552eff98810 -->
- sislex/sislexa-kanban: 0.2.144

<!-- release-train:4ee4e308-64a7-40aa-b00f-34d62df3a001 -->
- sislex/sislexa-kanban: 0.2.145

<!-- release-train:6e543662-b0e4-4c92-be98-d794b907e5ab -->
- sislex/sislexa-kanban: 0.2.146

<!-- release-train:056a9b06-18bd-496a-ae2a-0de0810fea5c -->
- sislex/sislexa-kanban: 0.2.147

<!-- release-train:e7ca710e-8352-4f04-87ba-182368f5b6ec -->

<!-- release-train:4181d464-0688-4488-acd2-0f4be39a13a7 -->

<!-- release-train:311b752a-b112-4ba5-b4b0-4a99a403d4ae -->

<!-- release-train:e48f81ad-e336-446a-bd46-00e72589427a -->
- sislex/sislexa-kanban: 0.2.148

<!-- release-train:d0356d53-29eb-4d5b-b78b-deca959584e7 -->

<!-- release-train:a17ab776-c71c-413e-8c9c-4870c00b8b16 -->
- sislex/sislexa-kanban: 0.2.149
