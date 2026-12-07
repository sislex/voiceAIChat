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

Chat models use a **full-access API token** of a production Core user; usage is charged
to that user. Create it in production → Account → Spaces → API tokens → access «full».
Store these settings in `.env` at the root of this Core repository (ignored by Git):

```sh
SISLEXA_MODEL_API_TOKEN=<full-access API token>
SISLEXA_MODEL_API_URL=https://89.125.68.35/api/model-runner
SISLEXA_MODEL_API_CA=/absolute/path/to/prod-caddy-root.crt
```

Leave CA empty for a publicly trusted certificate. Protect the file with mode `0600`.
Both `minimal:dev` and `minimal:prod` read it on every start. Each setting uses this priority:
CLI option → process environment → project `.env`. Other Core variables in that file are preserved.

If the project token is missing, minimal performs a one-time migration from
`<workspace>/sislexa-core-ui/apps/thin-client/server/.env`: it appends the token,
the URL derived from `SISLEXA_CORE_URL` (or the default production model API URL),
and `<workspace>/env/prod-caddy-root.crt` if present (otherwise empty CA).
Existing URL/CA assignments are preserved; an empty token assignment is preserved with a
new assignment appended. The project file receives mode `0600`; one message names the
destination without printing the token. Later starts use the project file.
If no token is available, minimal names `SISLEXA_MODEL_API_TOKEN` and the project file
to configure, and leaves the configured runner fallback available.
Explicit `--model-api-token-file` still supports a bare token or a legacy thin-client-format file.

### 3. Start

Development (working copies, no Docker, http://127.0.0.1:29273):

```sh
npm run minimal:dev
```

Docker with published releases (http://localhost:29080):

```sh
npm run minimal:prod
```

Omit `--model-api-ca` when Core has a publicly trusted certificate. On Windows use Windows paths,
e.g. `--model-api-token-file C:\Users\me\sislexa\thin.env`.

Dev always runs from the `dev` branch: before the start this repository and every working copy in
`~/sislexa-dev` are switched to `dev` and fast-forwarded to `origin/dev` (a `dev` branch checked out in
another worktree is replaced by a detached `origin/dev`), and dependencies are reinstalled (`npm ci`)
whenever `package-lock.json` differs from the last install by `minimal` — also for `node_modules` left
from another branch. A service that exits during start-up stops the start and prints its log tail. Uncommitted changes on another branch stop the start — commit or stash them;
`--keep-branches` runs whatever is checked out. Docker uses the published releases (`--from-dev`
builds the dev branches instead).

The first run installs Core dependencies; dev also clones the Identity, Billing, Storage and Core UI
working copies from their `dev` branches into `~/sislexa-dev` (`--workspace DIR` changes it) and
installs them, which takes several minutes. Dev runs in the foreground (Ctrl+C stops it); add
`--detach` to keep it in the background.

The resolved token settings are also saved into `.public/<dev|docker>/.env` (mode 600).
To rotate the default token, update the project `.env` and restart the mode.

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
  token the configured LLM runner is used.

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

Defaults (`scripts/public-build.mjs`, `DEFAULTS`): models `codex:gpt-5.6-terra,codex:gpt-5.6-luna`,
daily limit $0.10 per user (`100000` micro-USD, `Europe/Minsk`), storage quota 50 MB per user.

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
