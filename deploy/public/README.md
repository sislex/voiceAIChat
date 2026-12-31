# Public minimal Sislexa

The smallest Sislexa for open registration (target: `sislexa.by`): sign-up and sign-in
(Identity), billing with a daily limit per user (free use), chat (Chat/Required only, text-only
turns, cheap models) and file storage for chat attachments and the «Файлы» section. There are no
machines, Make, projects, studio or Kanban.


## Quick start (macOS, Linux, Windows)

### 1. Requirements

- Node 22 or newer and Git; GitHub access to the private `sislex` repositories.
- For the Docker mode: Docker Desktop (macOS/Windows) or Docker Engine (Linux), running.
- A clone of this repository. All commands run from its root, in Terminal, PowerShell or cmd.

### 2. Token for the models

Chat models are taken from production Core with a **full-access API token** of a Core user, so no
LLM runner is needed. Use one of:

- the `.env` of an existing thin client (`sislexa-core-ui/apps/thin-client/server/.env` with
  `SISLEXA_CORE_URL` and `SISLEXA_TOKEN`); or
- a new token: production → Account → Spaces → API tokens → access «full»; save it to a file in
  the same format:

  ```sh
  SISLEXA_CORE_URL=https://89.125.68.35
  SISLEXA_TOKEN=<full-access API token>
  ```

Keep the file outside the repository. For a Core with a private certificate (production Caddy's
internal CA) also have its root certificate file (for example `~/sislexa-dev/env/prod-caddy-root.crt`).
Usage is charged to the token's user on production.

**Default (no options):** `minimal:dev` and `minimal:prod` preserve the saved API mode,
token, URL and certificate in `.public/<dev|docker>`. Otherwise they read the project root `.env`
(`SISLEXA_MODEL_API_TOKEN` or `SISLEXA_TOKEN`, plus `SISLEXA_CORE_URL`), then fall back to
`<workspace>/sislexa-core-ui/apps/thin-client/server/.env` and `<workspace>/env/prod-caddy-root.crt`.
The default workspace is `$SISLEXA_HOME/dev` (`~/.sislexa/dev`); an existing `~/sislexa-dev`
is supported. Explicit `--model-api-*` options or `SISLEXA_MODEL_API_*` environment variables
override the saved settings. Without an API token minimal stops with setup instructions.

### 3. Start

Development (working copies, no Docker, http://127.0.0.1:29273):

```sh
npm run minimal:dev -- --model-api-token-file <path to .env> --model-api-ca <root.crt>
```

Docker with published releases (http://localhost:29080):

```sh
npm run minimal:prod -- --model-api-token-file <path to .env> --model-api-ca <root.crt>
```

Omit `--model-api-ca` when Core has a publicly trusted certificate. On Windows use Windows paths,
e.g. `--model-api-token-file C:\Users\me\sislexa\thin.env`.

Dev always runs from the `dev` branch: before the start this repository and every working copy in
`~/sislexa-dev` are switched to `dev` and fast-forwarded to `origin/dev` (a `dev` branch checked out in
another worktree is replaced by a detached `origin/dev`), and dependencies are reinstalled (`npm ci`)
whenever `package-lock.json` differs from the last install by `minimal` — also for `node_modules` left
from another branch. A service that exits during start-up stops the start and prints its log tail. Uncommitted changes on another branch stop the start — commit or stash them;
`npm run minimal:dev -- --keep-branches` runs whatever is checked out. The `--` separator is
required: `npm run minimal:dev --keep-branches` lets npm consume the flag, so the script may still
switch branches. Docker uses the published releases (`--from-dev` builds the dev branches instead).

The first run installs Core dependencies; dev also clones the Identity, Billing, Storage and Core UI
working copies from their `dev` branches into `~/sislexa-dev` (`--workspace DIR` changes it) and
installs them, which takes several minutes. Dev runs in the foreground (Ctrl+C stops it); add
`--detach` to keep it in the background. Both modes register `.public/dev/dev.pid` (or `--state DIR/dev.pid`)
and `minimal:stop` stops the supervisor and its service trees, including Windows watchers.
Startup checks all six dev ports before changing state or starting services. A busy port refuses
the new launch; stop the existing stand first. Use the same `--state DIR` for start and stop.

The token settings are saved into `.public/<dev|docker>/.env` (mode 600), so later starts need
only `npm run minimal:dev` or `npm run minimal:prod`. Pass the options again after the token changes.

### 4. Sign in and database

Every start ensures two users (password reset to `123`, unblocked): `admin` (administrator) and `user`
(ordinary user). `--test-users-password P` changes the password. Open sign-up is enabled too.

Each stand has its **own database**, never production: dev keeps SQLite files in `.public/dev/data`,
Docker its own Postgres in the Compose volume of project `sislexa-public`. Only the chat models go to
production (through the token). `npm run minimal:stop` keeps the data; `npm run public:docker:down`
removes the Docker data, and deleting `.public/dev` resets the dev stand.

### 5. Stop, update, remove

```sh
npm run minimal:stop              # stops dev and Docker, keeps all data
npm run minimal:prod -- --pinned  # Docker back to the published releases after a --from-dev build
npm run public:docker:down        # removes the Docker stand with its volumes (all data)
```

To update dev, start it again (it pulls `origin/dev` itself); to update Docker, pull this repository and run `npm run minimal:prod` again.

### Troubleshooting

- `ENOENT` or `… has no SISLEXA_TOKEN` — check the token file path and its `SISLEXA_TOKEN` line.
- Chat answers fail with a certificate error — pass `--model-api-ca` with the Core root certificate.
- `token_scope_denied` — the token is not full-access; create one with access «full».
- A port is busy — another stand is running; `npm run minimal:stop` or free ports 29273/29787
  (dev) and 29080 (Docker).
- Other options of `scripts/public-build.mjs` pass through unchanged (for example
  `npm run minimal:prod -- --from-dev`). Option details: `--model-api-url` overrides the address taken
  from `SISLEXA_CORE_URL` (default `https://89.125.68.35/api/model-runner`); environment alternatives
  are `SISLEXA_MODEL_API_TOKEN(_FILE)`, `SISLEXA_MODEL_API_URL` and `SISLEXA_MODEL_API_CA`; without a
  token minimal refuses to start. Direct `public:dev`/`public:docker` still support ordinary runners.

## Второй стенд на той же машине

Use a separate workspace for the dev clones. Replace the placeholder with its path.

```sh
node scripts/minimal.mjs dev --instance accept --workspace <папка с клонами dev>
node scripts/minimal.mjs status --instance accept
node scripts/minimal.mjs stop --instance accept
```

The acceptance UI runs at http://localhost:30273. All six native ports shift by
1000. Use `--port-offset 2000` for another range. Each name gets its own
`.public/dev-<name>` directory with databases, secrets, logs and `dev.pid`.
The same test logins (`admin` and `user`) belong to separate Identity databases.
Use separate browser profiles for simultaneous sessions because localhost cookies
are shared across ports.

`MINIMAL_INSTANCE=accept` also selects the instance. The CLI flag takes precedence.
With neither set, dev keeps `.public/dev` and the original ports. Named stop and
status skip Docker. The default stop leaves named instances running.

## Speech (optional)

When models use Core's API (`PUBLIC_CHAT_MODEL_API=true`), startup discovers
`capabilities.speechProxy` from its model health. Available speech kinds connect
automatically to `<Core origin>/api/speech-runner/v1/stt` and `/tts` with the
same models/full API token. The providing Core must enable `VC_SPEECH_API_PROXY=true`
and grant that token owner `voice.stt` / `voice.tts`. A configured model API CA
also applies to discovery. Older or unreachable Core leaves speech off without
failing startup.

Explicit speech URL or token keys in the state `.env` take precedence, including
empty values (to keep that kind off). To connect a runner explicitly, set its URL
and token in `.public/dev/.env` or the Docker state directory and restart:

```
PUBLIC_STT_RUNNER_URL=http://127.0.0.1:28791
PUBLIC_STT_RUNNER_TOKEN=…
PUBLIC_TTS_RUNNER_URL=http://127.0.0.1:28792
PUBLIC_TTS_RUNNER_TOKEN=…
```

A kind with both values gets `VC_*_RUNNER_URL`/`VC_*_RUNNER_TOKEN` in Core and its `voice.stt` /
`voice.tts` capability in the `standard` tariff; a URL without its token leaves the kind off. The
runners are the `sislex/voice` services (the ones production uses); from a Docker build the address
must be reachable from the Core container.

## Services

| Service | Source | Notes |
|---|---|---|
| `voicechat` (Core) | this repository, `server-runtime` target | `VC_APPLICATIONS=chat,identity,storage=…`, `VC_CHAT_TEXT_ONLY=true`, `VC_CHAT_REQUIRE_BILLING=true` |
| `identity` | `ghcr.io/sislex/identity` (pinned) | open sign-up comes from Core `app_config` |
| `billing` | `ghcr.io/sislex/billing` (pinned) | `BILLING_DAILY_USER_MICRO_USD` |
| `storage` | `sislex/storage` checkout, `apps/service/Dockerfile` | legacy Core sign-in mode |
| `storage-node` | this repository, `file-storage-node` target | one node with a data volume |
| `postgres` | `postgres:16-alpine` | Core and Identity share database `sislexa`; storage uses its own database `storage` (created by `postgres-init.sql`), because Core's embedded storage tables have the same `storage_*` names |
| `caddy` | `caddy:2-alpine` | automatic Let's Encrypt for `PUBLIC_DOMAIN` and `www.` |

Defaults (`scripts/public-build.mjs`, `DEFAULTS`): models `claude:haiku,claude:sonnet,codex:gpt-6.1-terra,codex:gpt-5.6-luna,claude:qwen-4-35b-a3b-direct,claude:inkling-2-mini-direct`,
daily limit $0.10 per user (`100000` micro-USD, `Europe/Minsk`), storage quota 50 MB per user. The mode «Sislexa: оператор» does not exist here (`VC_CHAT_TEXT_ONLY=true`),
not even for administrators. Chat instructions about the terminal, files, Git, pictures and tasks are not sent, and Claude
models get the chat instructions instead of those of the CLI: a first short question must not eat the daily limit.

## Commands

| Command | What it does |
|---|---|
| `npm run public:install -- [options]` | creates the private state: settings, secrets, component tokens, storage credentials |
| `npm run public:docker -- [--project P]` | builds and starts the Compose project, then enables sign-up and narrows the tariff to `chat.use` |
| `npm run public:docker:down -- [--project P]` | stops the project and removes its volumes (all data) |
| `npm run public:dev` | runs the same services from working copies (SQLite instead of Postgres; the storage service restarts on source changes and its web bundle is rebuilt on every edit, so a storage design change shows after a page reload; the storage UI also opens without the Core sign-in as `PUBLIC_STORAGE_DEV_USER` (default `admin`, empty turns it off) so that it works inside a preview frame), logs in `.public/dev/logs` |

Install options: `--mode docker|dev`, `--state DIR` (default `.public/<mode>`), `--domain`,
`--url`, `--tls <acme e-mail>` (default `admin@<domain>`), `--http-port`, `--https-port`, `--runner-url`,
`--runner-token-file`, `--smtp-url`, `--storage-source <sislex/storage checkout>` (test stand only), `--models`,
`--daily-micro-usd`, `--quota-bytes`, `--admin-password`. Without `--domain`, Docker serves plain HTTP on
`http://localhost:29080` (storage UI on `http://127.0.0.1:29080`); dev uses `http://127.0.0.1:29273`.
`public:dev` expects working copies of Identity, Billing, storage and Core UI next to each other
(`--workspace`, default `~/sislexa-dev`).

## Deploying on a clean server

1. Install Docker with Compose; open ports 80 and 443.
2. DNS: `A` records for `sislexa.by`, `www.sislexa.by` and `files.sislexa.by` → the server address.
3. Clone this repository and `sislex/storage` side by side; run `npm ci` in this repository
   (the installer uses the component runtime).
4. `npm run public:install -- --domain sislexa.by --tls admin@sislexa.by --runner-url <url> --runner-token-file <file> --smtp-url smtp://…`
5. `npm run public:docker`
6. The administrator account is `admin`; its password is `PUBLIC_ADMIN_PASSWORD` in the state `.env`.

The LLM runner must be reachable from the server (`PUBLIC_RUNNER_URL`) and must report
`accountingVersion: 1`; billing settles every turn through it. Without SMTP, confirmation and
password reset links are only written to the Identity log.

## Shared Identity of the public sites

Several public domains can share one user base, kept apart from production. The Identity in
`deploy/identity-public` runs on the production host with its own database:

- registration is open only there; a person registered on a public site signs in on every public
  domain but never on production, because production does not know the account;
- production accounts sign in on the public sites: the password is checked read-only against the
  production database (`docs/home-accounts.md` in `sislex/identity`);
- chats, projects, files and Make stay in the database of each site.

1. On the production host copy `deploy/identity-public` to a private directory and run
   `scripts/prod/identity-public-provision.sh <directory> <identity image> <site URL> <host> <site addresses>`,
   then `docker compose --env-file state/.env up -d` in that directory. Port 8444 answers only the
   listed addresses. Give the personal tariff `standard` of the new database only `chat.use`.
2. Issue a token per consumer (`core`, `billing`) with the component runtime CLI inside the
   `identity-public` container. Tokens live up to a year and are revoked one by one with the same CLI.
3. On the site put the tokens into `components/{core,billing}/outgoing/identity.token`, the session
   secret into `identity-session.secret`, and the Caddy root certificate (together with the model API
   certificate, if used) into `identity-ca.crt`; set the Identity address in both component configs and
   `PUBLIC_IDENTITY_URL` in the state `.env`; start Compose with
   `-f deploy/public/docker-compose.yml -f deploy/public/compose.identity-external.yml`.

4. Statistics are shared as well. `state/identity/sites.json` maps each `core` token id to its installation:
   `{"<token id>": {"site": "sislexa.by"}, "<production token id>": {"site": "Sislexa", "home": true}}`.
   Production joins with its own `core` token: `VC_SITE_USAGE_URL=http://identity-public:8798` and
   `VC_SITE_USAGE_TOKEN` in its `.env`. Only daily sums per account and model are sent, never texts.

While the production host is down nobody can sign in on the public sites. The admin switch for open
registration of the site has no effect here: use `IDENTITY_PUBLIC_SIGNUP`. After changing the
production mail password run the provisioning script again.

## Files in the shared storage

A public site can keep its files in the storage service of the main installation, on a disk of its own; people see
all their disks in the storage UI and have one quota (`sislex/storage`, `docs/kb/auth.md`).

1. Add the site to `STORAGE_SITES` of the storage service with `storage/app.token` and `storage/core-service.token`
   from the state directory of the site.
2. Copy the existing files with `import-disk` (`sislex/storage`, `docs/kb/metadata.md`).
3. Set `PUBLIC_STORAGE_SERVICE_URL` in the state `.env` and add `-f deploy/public/compose.storage-external.yml` to the
   Compose command; the bundled storage containers do not start. Do not name `storage` in `up`: that enables them.

While that service is unreachable the site chats without files.

## Operations

- Component tokens live 30 days. Renew them with
  `bash scripts/prod/component-rotation.sh --project sislexa-public` (root; `--dry-run` first),
  or install its daily timer (`scripts/prod/component-rotation.sh --install`, add `--project` to
  the unit's `ExecStart` when the host runs more than one installation).
- Storage reads Core's Identity token from `components/core/outgoing/identity.token` directly;
  the rotation restarts storage together with Core, so nothing is copied by hand.
- Change the daily limit with `npm run public:limit -- --usd 0.25` (add `--mode dev` for the dev
  build, `--time-zone Europe/Minsk` to change the day boundary): it updates the saved `.env` and
  Billing's stored policy together and restarts Billing.
- Back up the `postgres`, `core-data`, `billing-data` and `storage-blobs` volumes
  and the state directory.

## Legal pages

`/terms` and `/privacy` are plain files in `deploy/public/legal`, served by Caddy before Core. The Google consent
screen and the sign-in form link to them. Update the date in the page together with its text.
