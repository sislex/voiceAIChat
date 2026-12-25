---
updated: 2026-12-25
checked: a7cbda58d
title: Разработка, тестирование, диагностика и эксплуатация
aliases:
  - core:testing-operations.md#development-gate-npm-run-gatefast
  - core:testing-operations.md#minimal-stand-regression-checks-2
  - release-regression-base
areas:
  - scripts
  - .npmrc
  - package-lock.json
  - apps/server/vitest.config.ts
  - apps/server/src/server.test.ts
  - apps/server/src/db/chatSettings.test.ts
  - apps/server/src/db/promiseAudit.test.ts
  - apps/server/src/routes/modelRunner.ts
  - apps/server/src/routes/modelRunner.test.ts
  - apps/server/src/mcp/webMcp.ts
  - packages/shared/src/types.ts
  - packages/shared/src/pricing.ts
  - apps/server/src/mcp/runProcesses.ts
  - apps/server/src/mcp/runProcesses.test.ts
  - extra-tests.json
  - e2e/settings.e2e.test.ts
  - apps/server/src/playwrightReaderBridge
  - packages/shared/vitest.config.ts
  - Dockerfile
  - docker-compose.yml
  - docker-compose.parallel.yml
  - Caddyfile
---

# Разработка, тестирование, диагностика и эксплуатация

The production watchdog sources the production environment to preserve exported
Compose settings. It filters service containers by the Compose one-off label
and rechecks before recovery. `scripts/prod/watchdog.test.mjs` covers the
selection. The production snapshot exclusions also cover turn and stage
snapshot payloads, references and blobs.


## Studio skill regression

Run `npm run test:files -- apps/server/src/routes/studioSkills.test.ts apps/server/src/db/ownership.test.ts apps/server/src/db/promiseAudit.test.ts`
for proposal matching, consent, moderation, dependency rollback and persistence
checks. The REST tests seed finished Lab results and use tenant IDs from
Identity. They do not start model calls. The snapshot exclusion list includes
`studio_skills`. After committing changes to shared routes or schema, check
`npm run kb:check -- --strict` for all topics tracking those files.

## Studio mode preview regression

`npm run test:files -- apps/server/src/routes/studioModePreview.test.ts`
compares the preview with a captured model request and its saved manifest.
It checks merged instruction IDs, ordered revisions, unchanged legacy prompt
text after a read-only preview, and rejection of invalid or inaccessible inputs.

## Core snapshot and watchdog checks

`apps/server/src/db/ownership.test.ts` checks that all schema tables have an
owner and that snapshot exclusions agree with SNAPSHOT_SENSITIVE_TABLES.
Builtin revision history is Chat-owned persistent configuration and is retained;
turn/stage snapshot payloads and shared blobs remain excluded. See
[Studio persistence](data-auth.md#studio-persistence).

`scripts/prod/watchdog.sh` sources the production environment (including
export assignments), selects only the Compose voicechat container with
oneoff=False, and rechecks the same ID/state after the configured delay.
Recovery uses no-build, no-recreate and no-deps for voicechat alone.
`scripts/prod/watchdog.test.mjs` covers this selection and recovery boundary.
The Core UI package/lockfile now pin 1.5.149; owner UI behavior is checked in its
source repository, not inferred from that pin.


## Development gate: `npm run gate:fast`

The root command runs `scripts/application-gate.mjs --worktree`: it compares tracked
changes with `HEAD`, adds untracked files, and selects the affected application,
contract and tooling checks. Shared contracts and paths whose ownership cannot be
proved broaden the selection; a full plan delegates to `gate:all`. The canonical
command mapping is in `package.json`, the planner and executor are in
`scripts/application-gate.mjs`, and selection behavior is covered by
`scripts/application-gate.test.mjs`. This section is the target of the
`core:testing-operations.md#development-gate-npm-run-gatefast` knowledge alias.

For Node suites, `npm run test:files -- <files>` forms the reporter argument as a
module-relative URL with `new URL('./test-failure-reporter.mjs', import.meta.url).href`
in `scripts/test-files.mjs` and passes that URL to `--test-reporter`. This keeps
Windows drive letters out of the URL scheme and percent-encodes spaces on Windows
and POSIX. The runner reads the temporary JSON report before cleanup and prints
failed repository-relative paths in `GATE-FAILED-TESTS`.

The same root Node runner owns tests under `packages/kb-tools/`, even though that
package is outside the root npm workspaces. Run
`npm run test:files -- packages/kb-tools/cli.test.mjs` for its focused CLI suite;
`scripts/test-files.mjs` maps the path to the repository root and invokes Node's test
runner. The mapping regression is in `scripts/test-files.test.mjs`.

### Task gate for the dev lane

Run `npm run gate:task -- --base <sha>` for task feedback in the dev lane. The
implementation in `scripts/task-gate.mjs` takes the merge base with the supplied
SHA, combines tracked diff paths with untracked files, and selects workspace
typechecks plus explicit changed tests through the quick-gate planner. A docs-only
or empty diff runs only `kb:check`; root/config changes do not escalate to the full
gate, and browser, system and owner suites remain promotion-gate work.

The task gate caps one run at 1,000 reported test cases and 300 seconds, uses at
most four test workers, and exits 2 with `GATE-TASK-SLOW` evidence when either
budget is exceeded. It always prints the final `GATE-TASK` count/time summary and
keeps failed assertion details at the end of the log. Selection, budgets and
reporting are covered by `scripts/task-gate.test.mjs`.

## Extra test group (2026-12-09)

Owner decision: long suites that start real processes or move large payloads form the **extra**
group and run only when the owner asks for it — not in gates and not on a schedule. The list is `extra-tests.json` at the
repository root: `apps/server` suites `src/mcp/runProcesses.test.ts` and
`src/fileStorage/streaming.test.ts`, script suites `scripts/dev-stand-local.test.mjs` and
`scripts/browser-ui-release.test.mjs`. `npm run test:extra` (`scripts/extra-tests.mjs`) runs both
kinds at the same time and prints one line per kind with its time and exit code; a failing kind
prints its full output. `apps/server/vitest.config.ts` excludes the listed server suites unless
`VC_EXTRA_TESTS=1`; the script suites are simply absent from `test:tooling` and `test:tooling:dev`.
No full gate (`gate`, `gate:all`, `gate:app`, `gate:release`) ever runs an extra suite:
`relatedToolingTests` drops the group even when the script it covers changed. Only the quick gate
(`gate:quick`, `test:files`) still runs the extra suite a change touches: its file and related runs
set `VC_EXTRA_TESTS=1`, and its `relatedTooling` selects a script suite when its script changes.
`test:coverage` sets the variable too, so the coverage ratchet keeps counting these suites. To move
a suite into or out of the group, edit `extra-tests.json` (and the `test:tooling` chain for a script
suite); `scripts/extra-tests.test.mjs` checks that listed files exist and are in no gate chain.

## Server test critical path (2026-12-09)

In `apps/server/src/session.test.ts`, sequential cases with compatible options reuse a listening server within their suite. Permission checks use separate conversations and await the developer account and any conversation override before dispatch. The client waits for `claude.active` and matches `claude.done` by conversation ID. Password reset cases retain fresh servers to isolate request limits.

After the provider proxy regressions, the ordinary `@voicechat/server` Vitest run
reports 2748 cases (2693 passed and 55 skipped in the SISL-918 gate):
root `extra-tests.json` excludes `src/mcp/runProcesses.test.ts` (9 cases) and
`src/fileStorage/streaming.test.ts` (10 cases). `VC_EXTRA_TESTS=1` restores
both suites and the complete 2767-case inventory. This difference is test-group
selection, not lost coverage; `npm run test:extra` is the explicit extra-suite
entry point.

The 113 conversation REST cases are split across five semantic suites sharing
`routes/restHarness.ts`; the deployment frontend matrix is split between two
suites through `deploymentApplicationsHarness.ts`. Every test case still owns
its isolated server, database and temporary resources, while Vitest can schedule
the smaller files independently.

`db/chatSettings.test.ts` checks that field of work, learning goal and
expertise stay isolated by conversation and can be cleared. It also checks
advanced account personalization and rejects invalid context modes.

The multi-connection revision/restart case in
`db/chatSettings.test.ts` was slow because both synchronous SQLite drivers share
one event loop: the default busy wait prevented the lock holder from committing.
Only that test sets `busy_timeout = 0`, so lock contention reaches the existing
asynchronous retry immediately; it still checks competing writes, closes both
connections and reopens the file to verify persistence. Production connection
settings are unchanged.

`db/promiseAudit.test.ts` builds its TypeScript program from production DB files
as roots. TypeScript still resolves every imported dependency, so dependent types
remain part of the audit. A successful result is cached under
`node_modules/.cache/promise-audit.sha256`, fingerprinted by the complete resolved
source graph, TypeScript version, compiler options and the audit test itself.
Any changed dependency or rule invalidates the cache, and a failed audit is never
cached.

Process cleanup accepts `terminationGraceMs` for supervised run scope and sweep
options, with the production default remaining 10000 ms. The real-process
regression uses 200 ms and proves the signal order by recording SIGTERM before
observing SIGKILL, without a real ten-second wait.

## Tooling chain runs its parts at the same time (2026-12-09)

`full-gate.mjs::toolingCommand` splits the `test:tooling` / `test:tooling:dev` chain of the manifest
on ` && ` and `parallelChain` starts every part in the background, prints each part's output in the
manifest order when all have finished and returns the first failing status. The chain's short
circuit is gone: all parts always run. Measured on m6 (12 cores): 108 s in sequence, 53 s together.
The floor is one file, `scripts/dev-stand-local.test.mjs` (52 s alone, its tests run in sequence);
`scripts/browser-ui-release.test.mjs` takes 33 s alone, the rest of the first group 20 s. `npm run
test:tooling` typed by hand still runs the chain in sequence.

## Browser suites are switched off (2026-12-09)

Owner decision: browser (Chromium) suites do not run anywhere for now. `e2e/vitest.config.ts` has an
empty `include` with `passWithNoTests` unless `VC_BROWSER_TESTS=1`, so every entry point that uses
that config — `test:browser`, `gate`/`gate:all`/`gate:release` browser stages, `gate:quick` and
`gate:task` browser selections, `test:files` with `e2e/` paths, the `e2e:*` scripts — exits 0 without
starting a browser. `scripts/browser-gate.mjs` also returns before preparing the Kanban stand or
installing Chromium. Stage names and timings stay in the gate output (0 s). To run the suites:
`VC_BROWSER_TESTS=1 npm run test:browser` (or any `e2e:*` script). Re-enabling is removing the switch in
those two files. Measured on m6 (12 cores) before the switch: unit and tooling tests 70 s in parallel,
browser stage about 160 s, of which `e2e/routeResources.e2e.test.ts` alone took 136 s.

## Make repository Core regression checks

`apps/server/src/github/service.test.ts` covers Make conversation allocation and
idempotency without synthetic messages or Core projects, repository/Pages access,
owner isolation, combined creation quotas and deletion cascades.
`apps/server/src/agents/gitRun.test.ts` covers the Agent 0.28.0 `git.result`
envelope, legacy envelopes and credential masking. These injected checks do not
prove a live GitHub push or Pages deployment. Snapshot exclusions include
`github_make_projects` in both the ownership registry and the production list.

## npm network retries

The Make stand launcher sets `SISLEXA_MAKE_WATCH_CORE=1` and
`SISLEXA_TEST_TARIFFS=1`. The public build starts Core with `tsx watch`
and ignores `**/.stand/**` when watching is enabled. Test tariffs also
require local spend tracking, a non-production environment and
`HOST=127.0.0.1`.

For Windows Make stands, set the launch folder to the Core `scripts` directory and run `node make-stand.mjs --workspace <workspace>`. Starting from the repository root can trigger automatic dependency installation under the agent runtime before the command runs. The launcher selects Node 22 with matching npm (optional `NODE22_HOME`), prepends its directory to PATH, installs missing dependencies and checks better-sqlite3 with an in-memory query before starting public:dev. Keep the repository root available as a separate files stand. Leave nodedir unset for automatic header resolution.

The root `.npmrc` applies to `npm ci` and other npm fetches: npm retries failed downloads up to five times, with retry delays bounded from 2 to 30 seconds. The canonical values are maintained in `.npmrc`; Docker or workflow-specific retry loops are separate from this npm client policy.

## TypeScript runner platform pin

The root `package-lock.json` resolves `tsx` to 4.23.0. That package requests `esbuild ~0.28.0`; its nested `esbuild` and the optional `@esbuild/darwin-arm64` binary are both locked to 0.28.1. The Darwin package is restricted to `cpu: arm64` and `os: darwin`, so diagnostics for an Apple Silicon runner must compare this nested platform package rather than an unrelated top-level esbuild installation.

## Production watchdog checks

`scripts/prod/watchdog.test.mjs` covers the service container selection in
`watchdog.sh`. The watchdog filters by Compose project, service and
`oneoff=False`, then rechecks the same container and state after five
seconds by default. Recovery uses `--no-build --no-recreate --no-deps`
for the voicechat service.

## Production disk checks

Run `bash scripts/operator/prod-ops.sh disk` to inspect the current host without
changing it. The single JSON line contains `freeBytes` and `usedBytes` for `/`
and the Images size from `docker system df` as `dockerImagesSize` (null if unavailable).
For production, use `prod_disk` before preparation and again before deployment.
If `freeBytes` is below 10,000,000,000, notify the owner and do not deploy.
Before this fix, deployment did not refresh `/usr/local/lib/voicechat/prod-ops.sh`;
the helper from commit `d2e1071d7` has no `disk` case, so its default branch returns
JSON error `usage` with exit code 2. After health, expected-commit and delivery-authority
verification, `scripts/prod/deploy.sh` atomically replaces that installed file with the
checkout's executable helper, independently of component rotation. If an older helper
returns `usage` without timing out, Core runs one fixed read-only probe on the same
authorized agent.
Timeouts, nonzero exits and invalid metrics produce `prod_disk_measurement_failed`.
Treat a failed measurement as unknown free space and stop before deployment.
`apps/server/src/operator/operatorMcp.test.ts` exercises both paths on the test
host. `scripts/affected-check.test.mjs` checks the installed helper after update.

## Operator service switch checks

Run `python3 -B scripts/operator/test_prod_ops.py` from the repository root. The fixtures
use the real `deploy/compose.storage.yml` overlay and `render_local_image_pins` with a
fake Docker CLI. They check that the running container's Compose labels take precedence
over a newer file and that switching Storage leaves `storage-node` unchanged. The suite
covers a provisioned default, duplicate assignments, conflicting releases, shadowed pins
and recovery after a failed recreation. Rejected ambiguous inputs must leave the files
intact without a pull, backup or service restart.

## Local stand checks

`scripts/make-stand.mjs` enables `SISLEXA_MAKE_WATCH_CORE` and
`SISLEXA_TEST_TARIFFS`. With the watch flag set to `1`, `scripts/public-build.mjs`
starts Core with `tsx watch` and excludes `**/.stand/**`. Otherwise it uses
`tsx src/index.ts`. Test tariffs additionally require local spend tracking,
a non-production environment and `HOST=127.0.0.1`.

Run `npm run test:files -- apps/server/src/db/chatSettings.test.ts` to check
isolation and clearing of conversation-specific field of work, learning goal
and expertise, rejection of invalid expertise and context modes, and persistence
of advanced account profiles.

Run `npm run test:files -- apps/server/src/operator/operatorMcp.test.ts`
for discovery, access checks, cross-turn attachment, loopback conversation
reads, credential redaction and service arguments. The fixture uses a temporary
home and a separate Core database. Run `node --test scripts/dev-stand-local.test.mjs`
for the generated launcher's service status and restart checks.

## Machine screen checks

Run `npm run test:files -- apps/server/src/routes/remoteMedia.test.ts`
for device permissions, binary responses, the playback size limit, agent
reply validation and MCP tools. These tests use a simulated agent and a fake
TTS client.

Run `npm run test:files -- apps/server/src/routes/remoteScreen.test.ts apps/server/src/agents/wsAgent.test.ts`
for REST permissions, MCP image responses, revocation and agent registration.
The screen tests use a simulated agent socket and do not exercise native OS notifications.

## Browser window preparation checks

Focused regression files are `apps/server/src/makeBridge/windowPreparation.test.ts` (selection, deduplication and terminal fallback), `agents/browserWindowProtocol.test.ts` under the same server source root (validation, correlation and disconnect), `makeBridge/machineWindowRunner.test.ts` (health/relay), `playwrightReaderBridge/remote.integration.test.ts` (202, polling, owner isolation and automatic start), and `infra.caddy.test.ts` (both Caddy hosts and Compose release settings). `packages/shared/src/protocol.test.ts` checks the transport registry. These tests use injected agent/runner behavior; they do not prove a real Chrome installation on an unprepared desktop.

Module details: `core-ui:README.md`
Module details: `web-reader:README.md`

The runner discovery tests also reject missing metadata, foreign installation
paths, wrong versions and missing installation markers before HTTP health calls.
The Reader integration fixture begins with an existing dev descriptor, verifies
that preparation still runs, then supplies the official descriptor/marker and
checks automatic opening in all three Reader/Web Reader mode combinations.

## Make window recovery checks

`apps/server/src/makeBridge/coreRpc.test.ts` covers window status/close RPC,
conversation ownership, previous-binding validation and binding changes.
`apps/server/src/playwrightReaderBridge/readerEngine.test.ts` covers passing
authorized window intent to Reader. These Core checks do not replace the paired
Make/Reader tests or local acceptance with an actual browser-runner restart.
See [window recovery](features/make-browser.md#stand-window-recovery).

## Speech proxy regression checks

`npm run test:files -- apps/server/src/routes/speechRunner.test.ts scripts/public-build.test.mjs`
covers speech scope/tariff refusal, service-token replacement, HTTP and WebSocket
relay, unavailable/disabled proxy, limits, and real consumer clients against fake
speech runners. Public-build tests cover optional discovery and explicit-setting
precedence. These tests establish transport behavior, not production speech
quality or a live production-token smoke test.

## Minimal stand regression checks

The external Storage fixture in `scripts/public-build.test.mjs` checks that the
stand omits local Storage services with an external URL, normalizes that URL,
and validates node descriptors, required token settings and an empty application
token. `scripts/minimal-stop-all.test.mjs` covers discovery and termination of
listeners on the reserved development ports; `npm run test:minimal-stop`
exercises the separate dev listener recovery command. `scripts/system-gate.test.mjs`
covers Chromium preparation before owner tests and the shared absolute browser
cache. Nested gate markers remain diagnostic in `scripts/tooling-tests.test.mjs`.

`node --test scripts/minimal.test.mjs scripts/public-build.test.mjs` covers saved API
credentials, project `.env` selection, missing-token refusal, occupied IPv4/IPv6 ports,
foreground PID registration and stopping a supervisor with child and grandchild processes.
Minimal recovery fixtures run the real CLI without installed packages or npm/Git
on PATH. The status test expects exit code 0 and exactly one `Dev build is not running`
line for both the direct script path and a directory junction on Windows or a
directory symlink on Unix; this exercises the real-path entry-point comparison rather
than only the command implementation. A separate `node -e` test imports `minimal.mjs`
with `process.argv[1]` absent or pointing to a missing file and checks for exit code 0
and empty stdout and stderr, preserving safe library-style imports.

The fixtures also verify stop/status without dependencies, stopping a live supervisor
with a changed lock while preserving dependency sentinel/stamp files, and rejecting
dev startup before installation when the supervisor is alive. An injected installer
checks `--allow-remote=all` for a component without `.npmrc` and lock-stamp reuse.
`apps/server/src/billing/chatAccounting.test.ts` checks admission reason logging and exclusion
of private prompts, credentials and arbitrary exception text. Native Windows process/port
smoke checks do not establish that the complete multi-service stand is ready.

Native minimal dev resolves `--instance NAME` before `MINIMAL_INSTANCE`. The unnamed
configuration retains `.public/dev` and Core/UI/Identity/Billing/Storage/node ports
29787/29273/29798/29800/29899/29895. A named configuration uses `.public/dev-NAME`
and adds 1000 to every port unless `--port-offset N` is supplied. Tests assert that
PID files, logs, SQLite databases and seeded Identity users follow the selected state,
that named stop/status do not inspect Docker or affect the unnamed supervisor, and that
port-conflict errors name the instance. They also verify that changing an offset rewrites
generated peer URLs plus saved public and Storage URLs without replacing credentials.
Run `node --test scripts/minimal.test.mjs scripts/public-build.test.mjs` for this coverage.

`scripts/minimal.test.mjs` also covers workspace selection, dev-branch synchronization
without discarding local changes, lockfile installation stamps and thin-client
model API defaults. Workspace tests use temporary home directories to verify the
shared `scripts/sislexa-paths.mjs` resolver: trimmed `SISLEXA_HOME`, the default
`~/.sislexa/dev`, both explicit `--workspace` forms, and discovery of an existing
`~/sislexa-dev` only when the preferred workspace is absent. They assert one legacy
warning, preference for an existing new directory, and no directory creation during
path selection. These are resolver/unit checks and do not create or start an actual
local stand. See [minimal build paths](deploy.md#public-minimal-build-sislexa-by).

Credential cases cover project `.env` precedence over saved state, prompts and
missing-token refusal. `scripts/public-build.test.mjs` covers model API settings and
the generated Identity test-user setup; these tests do not establish live provider
access or a production database migration.

## Local model CLI authentication checks

`node --test scripts/model-login.test.mjs` covers the standalone login command
using temporary homes, synthetic tokens and a loopback Core stub. It verifies
byte-exact restoration, missing settings, partial connection/logout, token
permissions and transport, health refusal, TOML preservation and status.
The suite is included in both `test:tooling` and `test:tooling:dev`.

`MODEL_LOGIN_LIVE_CLI=1 node --test scripts/model-login.test.mjs` additionally
runs installed Claude and Codex against that stub. The stub deliberately rejects
provider requests after their routing and authentication headers are observed;
no production credentials or real model endpoint are used. Without the opt-in,
that installed-client case is skipped. See
[CLI authentication](llm.md#local-cli-authentication-subscription-or-sislexa-core).

## Stand model API regression checks

`node --test scripts/stand.test.mjs` checks model API configuration precedence,
mandatory URL/token pairing, catalog doctor errors (including 401/402), and
status warning/credential forwarding without a network probe. The runner client
health test preserves the API base path and bearer token. `turns.test.ts` checks
that workspace tools require authorized transit on a model API stand.
The Chat/Required cases cover the separate file-only grant, including text-only
deployments, and verify that visual fallback requires executor support.
`fileStorage/chatRead.test.ts` covers ownership, limits, UTF-8 ranges and previews.
`mcp/historyMcp.test.ts` checks the tool inventory and grant revocation.
`mcp/webMcp.test.ts` checks W1 signing, model-specific tool lists, revocation
and quotas. `routes/rest.conversationSettings.test.ts` applies Required
and toggles Web. `routes/modelRunner.test.ts` checks that the space token
owns both the parent operation and search, and that search cost reaches
the consumer. These tests use simulated services.

The separate `web_search` intermediary is a Gemma-only path: the normalized
model controls the Web grant, `gemma-*` disables native search on the parent
request, and the MCP call runs a separately billed Haiku search. Commit
`b107ffee5` removed `gemma-4-31b-direct` from `CLAUDE_MODELS`; an unregistered
ID therefore normalized to `default`, leaving `nativeWebSearch: true` and
bypassing that path. Commit `197801d1f` later removed the remaining shipped
Gemma entry. The regression case now registers `gemma-4-31b-direct` only for
the test and removes it in `afterEach`; its zero-rate pricing entry remains in
`packages/shared/src/pricing.ts`. Keep this fixture registration when testing
the separate search billing path while the production catalog has no Gemma.

`npm run test:files -- apps/server/src/routes/modelRunner.test.ts` includes a
two-Core WebSocket test with a local Billing transport that must never be called,
a fake upstream runner reply, and an upstream token-attributed usage assertion.
It does not establish a live production-token smoke test.

## Clean stand fixture checks

Run `node --import tsx --test scripts/stand-seed.test.mjs` for offline
credential/address checks and dump normalization. PostgreSQL restore and
reproducibility cases skip unless `VC_TEST_DB_URL` is set. To execute all four,
use `VC_TEST_DB_URL=postgres://USER@127.0.0.1:5432/postgres node --import tsx --test scripts/stand-seed.test.mjs`
with PostgreSQL client tools on PATH and database-creation permission.

The tests restore the committed dump through `psql -X -v ON_ERROR_STOP=1`,
open `VoiceChatDb`, compare schema columns, verify both logins/roles,
onboarding and tariff access, and check empty conversations and one team space.
They also regenerate the fixture twice and check cleanup after an exception.
Only generated `stand_seed_*` databases are created and removed; the URL's
database path is replaced by the maintenance database `postgres`.
The fixture hashes are intentionally public test credentials, not secrets.
See [generation and restore](deploy.md#clean-stand-database-fixture).

## Deployment failure regression checks

Protected fixtures in `scripts/affected-check.test.mjs` and
`scripts/browser-ui-release.test.mjs` use `scripts/protected-test-directory.mjs`.
They live in `DELIVERY_ATTEMPT_ROOT/tmp` during delivery, otherwise in
`SISLEXA_HOME/tmp` (default `~/.sislexa/tmp`, resolved by `sislexa-paths.mjs`),
outside the candidate checkout. The base and new fixture directory have mode
0700. Before creating a fixture, the helper removes directories of that test's
prefix (`.delivery-fence-test-` or `.ui-delivery-test-`) with a six-character
alphanumeric suffix and an mtime older than one hour. It preserves fresh
directories, unrelated names, files and symbolic links. Normal teardown still
removes each fixture; SIGKILL leftovers are reclaimed by a later creation after
the age threshold. `node --test scripts/protected-test-directory.test.mjs`
checks path precedence, permissions, a killed creator and selective cleanup.

`scripts/prod/test_compose_env.py` checks the credential boundary in both
`compose_env.py run --deployment` and the deploy shell's actual `app_compose`
function. A fake Docker executable captures the child environment and exit code:
inherited runtime secrets are absent with or without a dotenv file, while release
metadata, application selection, profiles, the image-pin Compose chain, Docker
connection and the shell's fenced call are preserved. When Docker Compose is
available, config-only fixtures verify repeated credential rotation, missing-secret
fallback and `--file` forwarding; they do not start containers. Run this focused
suite with `PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/prod
-p 'test_compose_env.py'`. The stand suite's
`test_external_application_credentials_reach_only_core` retains coverage of ordinary
`run` calls that intentionally accept credentials from their environment.

`scripts/application-frontend.test.mjs` copies pinned owner frontend packages
into its temporary fixture and recursively adds owner-write permission to those
copies. Installed packages may come from a read-only shared dependency store;
fixture mutations must not depend on the source package's permission bits.

`scripts/application-build.test.mjs` exercises the Dockerfile npm retry flags
against a local HTTP server that resets the first vendor-archive connection.
The volume migration fixture in `scripts/affected-check.test.mjs` copies
`scripts/prod/compose_env.py` into its temporary repository because `deploy.sh`
resolves this helper from `VC_REPO_DIR` before invoking Compose.
`scripts/affected-check.test.mjs` verifies recovery after a known Compose failure
at the previous commit, historical reconciliation without `composeCompleted`,
admission of the next operation, and continued blocking after unknown completion.
`scripts/prod/test_release_manager_profiles.py` checks that a synchronous Core
build error preserves the diagnostic, returns exit 78 and ends stdout with
`VC_DEPLOY_FAILED_BEFORE_SWITCH` without starting the launcher. It also checks
that a mismatched local Storage image stops the wrapper before build and launch.
The deployment fixtures in `scripts/affected-check.test.mjs` use a copy of the
launcher that reads the fixture's production.env even after detaching. They
verify one rotation install after a healthy deploy with components.

`scripts/deploy-git-retry.test.mjs` substitutes Git and sleep to check recovery
after a network error, immediate failure on a fast-forward conflict and the
four-attempt limit. The detached pull test checks three 20-second waits, a
failed operation still in phase `preparing` with Git exit 128, and exit 78
with the same marker for Release Center. Run `node --test scripts/deploy-git-retry.test.mjs`.

`scripts/prod/test_owner_image_switches.py` covers resolving the previous
commit from a target operation's `previousCommit` without querying the Core
container, installed release metadata precedence, container fallback, and an
explicit failure when the previous commit is unknown. Its image verification
cases accept matching reference and ID, then reject both an unexpected owner
reference and an unexpected Docker image ID.
`test_release_manager_profiles.py` also verifies that loading the installed
release metadata preserves the selected target and forwards the previous commit.
Run these focused checks with `PYTHONDONTWRITEBYTECODE=1 python3 -m unittest
discover -s scripts/prod -p 'test_owner_image_switches.py'` and the same command
with `test_release_manager_profiles.py`. They use fixtures, not production Docker.

## Browser temporary paths and release verification

To verify operator recovery from a failed branch step, run
`node --import tsx --test --test-name-pattern='launcher maps|operator resume|from-dev reconciles a timed-out' scripts/operator/release-train-launcher.test.mjs scripts/release-train-run.test.mjs`.
The fixtures check job deduplication, safe status, checkpoint validation and
branch reconciliation after a lost response. The operator MCP tests cover
owner confirmation and binding the job to its original project and machine.

Run `node --test --test-name-pattern='reports all blockers' scripts/release-train-run.test.mjs`
to check `--apps core --from-dev` offline. The test verifies that `createJournal`
reports every failed prerequisite by name and flags missing Core data before
publication. It checks the exact message to exclude secret details and confirms
that an unrelated owner error alone does not block Core.

Run the Make pinning regression tests offline with
`node --import tsx --test --test-name-pattern='Core frontend pin with --apps make|Core release stops before branch creation' scripts/release-train-run.test.mjs`.
The Make fixture checks that the main and contracts archives share a release
version and commit, that the shared workspace manifest is committed, and that
the lockfile reflects the archive's peer dependencies. The Core-only fixture
checks that mismatched Make versions stop the train before the Release Center
branch request even with `--no-tests`.

Deployment tests in `scripts/affected-check.test.mjs` run a copy of the launcher
that reads the fixture's production.env even after the detached child re-executes
it. The fixture records component rotation calls. For providers without a runnable
CLI, `scripts/prod/component-rotation.sh` uses the Core image with the provider's
volumes and networking disabled.

`scripts/deploy-git-retry.test.mjs` exercises the deploy helper with fake Git and
sleep commands. Both the deploy helper and the release train Git adapter allow
four attempts for transient network failures, waiting 20 seconds before each
of the three retries. Other errors stop immediately. `scripts/release-train-run.test.mjs` checks the
release train's error classification.

Run `node --import tsx --test --test-name-pattern='preflight' scripts/release-train-run.test.mjs`
offline to check recovery before branch creation. The fixture injects a timeout
on the agent-specific preflight request and HTTP 503 on the branch list, then
checks the retry logs and a single branch POST. Three consecutive timeouts
must leave preflight pending after delays of 1 and 2 seconds. Resuming the saved
journal runs only preflight and branch, with one owner publication across both
runs. An explicit rejection stops after one check without creating a branch.

Run `node --import tsx --test --test-name-pattern='timed-out branch POST|from-dev stops on Release Center' scripts/release-train-run.test.mjs`
offline to check fast branch creation. The fixture simulates a lost POST response
and verifies that the train reuses the planned branch only when its SHA matches
the journal pin and `fast` is true. Either mismatch blocks deployment. If the
branch is missing, resume checks again and creates it only if still absent.
The tests count branch requests and owner publications to catch duplicates,
including when the branch first appears on resume. A separate rejection case
checks the configuration hint for `fast_release_disabled`.

The same suite uses temporary Git repositories to resume a train after pinning
and before the Core gate. When only `docs/kb/README.md` conflicts, the regenerated
index must include both the pinned topic and the concurrent dev topic. A conflict
in `docker-compose.yml` alone or alongside the index, or a failed index generator,
must abort the rebase and leave the recorded pin and remote dev unchanged.
All four cases verify that resuming does not repeat owner publication.

`scripts/prod/test_local_image_pins.py` and `test_release_manager_profiles.py`
cover the release-specific Storage image override. The check verifies the local
image ID and requires the resolved Compose service to use the pinned image with
`pull_policy: never` and no build section.

`scripts/release-train-run.test.mjs` checks that failure retains the workspace,
successful resume removes it while preserving the completed JSON journal, and
a successful train removes only unlocked failed workspaces older than 48 hours.
The test fixes the clock and covers the exact 48-hour boundary, recent failures,
running/locked trains and malformed/missing journals. Concrete-adapter tests
inspect clone contents before the final step returns because completion deletes
the workspace. See [release train execution](deploy.md#release-train-execution-c01).

The partial clone test injects a promisor remote failure during `checkout --detach`
and verifies four checkout calls with three 20-second waits. Run
`node --test --test-name-pattern='partial clone checkout|GIT_NETWORK_FAILURE' scripts/release-train-run.test.mjs`.

The `Core frontend pin with --apps make` case builds a local npm archive and runs
`applyComposition` against the Core fixture. It checks that composition precedes
`vendor:publish` and both precede the Core gate and release branch creation.
The fixture records the publish command without uploading anything. Assertions
compare the archive bytes, dependency URLs, lockfile integrity and artifact metadata
with the Make release and its commit. The `--apps identity` case verifies that
both steps are skipped and the existing Make pins stay unchanged.

The same suite covers temporary Docker configuration with explicit `DOCKER_CONFIG`
and the `HOME/.docker` fallback. Its 18 fixture cases cover available plugins and
contexts, credentials-only configuration, missing `config.json`, and successful
publication or login/publication failure. They verify plugin/context access,
`currentContext` preservation, exclusion of registry credentials and credential
helpers, temporary-directory cleanup, and unchanged source configuration. Docker
and GitHub calls are injected; these checks do not prove a live buildx build.

`browser-gate.mjs` replaces a TMPDIR longer than 40 characters with a unique
`/tmp/vc-e2e-*` directory for child processes, then removes it in `finally`.
This avoids macOS Unix-socket path collisions in deeply nested task/merge
checkouts; the parent environment is unchanged. Browser batches remain bounded
to one or two workers and the reviewed parallel-suite allowlist.

`release-train-run.mjs` gives post-deploy health verification a separate five-minute
budget. Transport failures and HTTP 502/503 retry with bounded backoff; an observed
version or commit mismatch fails immediately. The expected commit comes from the
journal's release branch result. Owner docs-only release reuse is proven by
`release-train.mjs`: GitHub comparison must be ahead/identical, contain fewer than
300 files, and include only `docs/kb/` paths (including previous rename paths).
A saturated or unverified comparison requires a new release version.

Run `node --test scripts/operator/release-train-launcher.test.mjs` to check
`status` with fake logs in a temporary home directory. For a failed Core UI job,
the launcher appends up to 20 lines from the `publish-vX.Y.Z-try2.log` referenced
in the last 40 job lines. The tests verify that the second failure appears without
the first attempt's details or npm, Bearer and GitHub credentials. If the second
log is missing, the original job error remains intact. No release is started.

Run `node --test scripts/release-train-docker.test.mjs` to check local image
retention, running container protection, pruning and Colima trim with a fake
command runner. A temporary home isolates the shared lock test, which covers
competing jobs during publication and cleanup, including partial failure.

Check syntax with `zsh -fn scripts/operator/release-train-launcher.sh`.
The launcher suite above runs the full `core_ui` function offline with temporary
stand-ins for Git, gh, npm and `sislexa-core-ui-release-dev`; none of the fixtures
publishes a package or contacts a remote. A matching dev lock race must invoke the
publisher once, retry the fetch once, then resume that publisher's pin and upload
vendor archives in order. Conflicting tracking, fetched, advertised or
remote SHAs, a second ref error, a failed retry or a network error must stop
before pinning. A dirty Core checkout must stop before checkout and upload.
The fixtures also reject reset, force and direct ref updates.

For a separate manual version probe, stop before the machine publisher.
With zsh `NOMATCH` enabled, have a stub for `gh` require four arguments
(`api`, `repos/sislex/sislexa-core-ui/contents/package.json?ref=main`, `--jq`, `.content`).
Return Base64-encoded `{"version":"1.2.39"}` and expect `Core UI 1.2.39 -> 1.2.40`.
This catches an unquoted `?` that zsh would expand before calling the stub.

<a id="development-gate-npm-run-gatefast"></a>
<a id="task-gate-for-the-dev-lane"></a>

## Development gate: `npm run gate:fast`

The dependency installation step in Core development runs on Kanban machines is
served by Kanban’s dependency store (SK-178, `@sislexa/task-runtime` 0.1.4).
With an unchanged `package-lock.json`, the dependency set is attached from the
store; the step log contains one line with the outcome (reused from the store,
newly created, or bypassed with a reason) and elapsed time. With Kanban SK-179,
the step log also includes a phase breakdown (dependency set attachment time and
executor overhead), and the expected step duration on a store hit is up to 2 seconds.
Keep the recipe as
`npm ci`, optionally preceded only by `set -eu; cd -- "$SLUG"`: any other wrapper
makes Kanban treat it as a custom command and install outside the store.
Details: `kanban:docs/kb/ci-qa-merge.md`.

`gate:fast` uses `scripts/application-gate.mjs --worktree`, which differs
from the bounded task gate below. `planAllApplicationChecks` returns the full
plan as soon as a non-document path is neither reviewed tooling nor owned by an
application. Therefore `scripts/prod/snapshot-exclude.txt` selects `gate:all`:
it is not in the narrow tooling allowlist and `applicationForPath` has no owner
for it, even when the same diff changes its owning database classification.
`artifacts/gate-timings/changed.json` records the selected plan. A transport
timeout without completed results is not a successful gate.

## Task gate

The task runner passes `GATE_REPOSITORY_ROOT` to its children. The KB CLI
preserves existing indexes in that checkout. Core ignores the local README,
so regenerating it after a gate leaves Git status unchanged.

`scripts/affected-check.mjs` resolves the base in `parseOptions` from explicit
`--base`, otherwise `HEAD` for `--worktree`, otherwise `origin/${BASE_BRANCH}`
with `main` as the fallback for an unset or empty environment variable.
`--base` and `--worktree` are mutually exclusive. Its parser test saves and
restores `BASE_BRANCH`, checks unset/empty defaults and `dev`, and verifies
that explicit CLI options override the environment. This isolates the default
assertion from delivery workflows that export `BASE_BRANCH=dev`.

`npm run gate:task -- --base <sha>` is the bounded feedback gate for the dev lane;
promotion retains the full checks that this gate deliberately omits. It compares the
merge base with the current worktree, including untracked files, and requires exactly
the explicit `--base <sha>` argument. It reuses `quickPlanCommands` in task mode:
only changed workspace packages are typechecked. Test selection is ordered:
changed test files first, then tests named after a changed source module in the
same package (`x.test.ts` / `x.dom.test.tsx`, including JavaScript equivalents),
then other tests that import a changed file directly, provided there are at most
10 such files. Above that threshold none of those additional importers run; the
gate prints `GATE-TASK-DEFERRED: <n> direct importer file(s) left to the promotion gate`.
Files are deduplicated. The task planner never traverses transitive imports or
uses `vitest related`. Script tests follow the same selection with Node's test
runner. Selected files run in parallel with at most four workers per runner;
runner groups execute sequentially so the total worker limit remains four.
No builds, browser E2E, system suites, owner suites or artifact
verification are added. Root, lockfile and configuration changes never escalate
this mode to the full gate; promotion owns that coverage. A docs-only or empty
diff runs `npm run kb:check` only. Failure to read the diff fails closed.

The task budget is 1000 test cases and 300 seconds (5 minutes, owner decision
2026-10-07) of total wall time, including
planning and typecheck. Each command receives the remaining timeout. Reports
count actual cases (not files), with `GATE-TASK-CASE:` evidence; a breach exits 2, prints `GATE-TASK-SLOW:` and then the
test files sorted by duration plus unfinished files/commands, one per line. Ordinary failures exit 1. Every
execution ends with `GATE-TASK: tests=<n> seconds=<s>`. Vitest reports are available
after its run finishes; on timeout, unfinished file names identify the work for
promotion even when no result report was written. Node reports are persisted
after each result. Temporary reports live under `artifacts/gate-task` and are
removed after reading. Missing successful-run reports fail the gate.

Node reports preserve each assertion's status and failure messages, matching
the fields consumed from Vitest reports. After the complete `GATE-TASK-CASE`
inventory, the gate repeats failed assertions as `GATE-TASK-FAILED: <file>: <name>`
with their error messages immediately before the final count/time summary.
This keeps the original failure in workflow log tails even when later tests
pass. `GATE-TASK-CASE` lists all reported cases and is not a failure marker.
The reporter change does not alter test selection, budgets or runner exit codes.

`scripts/task-gate.mjs` writes each Vitest `assertion.fullName` to
`GATE-TASK-CASE` without escaping. Parameterized values therefore become part
of the gate log verbatim, including NUL. Keep a NUL regression in a test body
under a safe static test name instead of interpolating the value through
`it.each` and `%s`.

Focused regression coverage: `node --import tsx --test
scripts/task-gate.test.mjs scripts/task-tests.test.mjs scripts/quick-gate.test.mjs scripts/test-files.test.mjs`.
It covers selection, docs-only execution, count/time breaches, failure handling
and real Node/Vitest report adapters. This gate does not commission a stand or
replace full repository and release checks at promotion.
The dev-to-main promotion gate retains its full selection and budgets.

### Identity owner task gate

Identity has its own `scripts/gate-task.mjs`: it typechecks and tests every
workspace touched since the supplied base; a change outside workspaces selects
all owner workspaces. Its `gate:fast` aliases the full owner gate, so development
uses `npm run gate:task -- --base <sha>` inside the Identity checkout.

Identity's server Vitest configuration bounds file concurrency to one worker.
This preserves real password hashing and the existing five-second deadlines
on shared runners. The SISL-763 tests cover signup closure, malformed fields,
resend rotation, one-use/expired verification and reset, neutral reset responses,
and session revocation; their mailbox is injected in memory. SMTP transport has
separate tests and this combination is not immutable-stand Mailpit acceptance.

An Identity task-gate failure can print `tests=0` even after Vitest executed
tests: the counter is updated only after a successful Vitest exit, and the
temporary JSON report is removed in `finally`. Inspect the preceding test
output; zero in that summary does not establish that discovery found no tests.

## Portable stand focused checks

`node --test scripts/stand.test.mjs scripts/dev-stand-local.test.mjs` covers the
portable CLI and the existing shared/source/run launcher behavior. The CLI tests
inject process and port probes: they exercise actionable doctor failures, dotenv
parsing, model format checks, service profiles, clone planning, repeated creation,
updates and the `destroy --yes` guard without GitHub or a real Postgres service.
The tree-walk regression creates `.stand/repos/x/a.test.ts` in a temporary root
and verifies that discovery and affected-package selection omit it.

Core TypeScript/Vitest configs, application/quick planners and test/task tree
walks exclude `.stand`; Core's watcher ignores `**/.stand/**`. These checks do not
prove live multi-repository startup or browser login. Commissioning requires
separate ports and a database; preserve existing user stands during validation.

## Dev stand focused checks (C02)

`scripts/dev-stand-local.test.mjs` starts real loopback HTTP processes. Its fake
Core UI is configured through `VC_WEB_PORT`, while the other fake services use
`PORT`. The fixture must explicitly clear an ambient `PORT` when it constructs
the stand environment: otherwise a gate worker's inherited port wins over
`VC_WEB_PORT`, the fake UI listens at the wrong address and readiness times out.
This is environment isolation, not a longer timeout; the existing process,
readiness and shutdown assertions stay unchanged.

Run `npm run test:files -- scripts/dev-stand.test.mjs scripts/owner-pins.test.mjs
scripts/release-composition.test.mjs scripts/shared-chat-artifacts.test.mjs
apps/server/src/kanbanBridge/proxy.test.ts` as one command. The gateway integration
test uses the first three `DELIVERY_PORTS` (24000–24002 when unassigned), writes
only a temporary manifest under `DELIVERY_ATTEMPT_ROOT/tmp` when supplied, and
closes its servers. It verifies base fallback, live SSE delivery before response
completion, WebSocket frame echo, atomic manifest reload, reset and invalid
manifest rejection. Pure tests cover prefix precedence, Core's stand environment
and dev-version rejection at release, pin and Desktop provenance boundaries.
Core proxy injection tests cover the B01 REST methods and session forwarding.

Typecheck Core with `npm run -w @voicechat/server typecheck`. Check the new Node
entrypoints with `node node_modules/typescript/bin/tsc --noEmit --allowJs --checkJs
--target es2022 --module nodenext --skipLibCheck --allowImportingTsExtensions
scripts/dev-gateway.mjs scripts/dev-component.mjs scripts/release-version.mjs`.
Use `gate:quick -- --base <sha> --dry-run` to inspect affected-test selection.
Root package-script changes can select the full gate; in supervised delivery,
leave that gate to the supervisor. Sandbox `listen EPERM` prevents the real
transport check; `spawnSync tar EPERM` prevents existing release archive fixture
tests. Report these as requiring supervisor execution, not passing checks.

Code checks do not commission a dev stand: the environment owner/operator still
allocates a copied database/data directory, writes the manifest and checks LAN
and Tailscale reachability on the assigned gateway port.

## Core UI test ownership

In `e2e/routeResources.e2e.test.ts`, mobile Account, Settings and Machines open
the shared sidebar by touch. The test hit-checks the toggle before scrolling,
checks the selected item (Расходы, LLM or Обзор парка), closes the drawer by
touch and checks that the route is unchanged. The published per-section menu
buttons and the shared toolbar toggle both open this drawer. The Account period
filter has a separate hit test after closing. A generic content button can be
below the fold on these screens even when navigation is usable.

The Kanban message navigation scenario in `e2e/universalSearch.e2e.test.ts`
checks the message inside the timeline (`data-testid="scroll"`) before and
after reload. A matching last-message preview in the conversation list does
not establish that the target conversation opened.

Core UI runs the Core browser suites from the revision in
`system-tests/core-fixture.json` or `SISLEXA_TEST_CORE_COMMIT`. With a Core
revision that defaults browser tests off, use `VC_BROWSER_TESTS=1 npm run gate:release`
in Core UI and verify that both routeResources and universalSearch actually ran.

Settings/onboarding browser integration distinguishes missing voice modules
from configured but unavailable ones. `e2e/settings.e2e.test.ts` starts a
loopback STT/TTS fixture that returns 503 for the diagnostic and progress
scenarios; the real Core capability response must still report `configured:
true`. Both STT and TTS now probe endpoint health, so the fixture's 503 response
produces the retryable runner-outage diagnostic with `configured: true,
available: false`. The fixture no longer raises `VC_MIN_MEM_TTS`: it asserts
`code: runner_unavailable`, `retryable: true` and `reason: Озвучка пока недоступна`
for TTS, then checks disabled controls and unchanged settings.
Its chat-only scenario restarts Core with both voice endpoints absent and verifies
that the published UI hides automatic and manual onboarding, including the absent
TTS settings deep link, while preserving `onboarded: false`, saved progress and
the selected theme. Assert the actual capabilities response and loaded theme
before checking absence; navigation buttons alone are not a load barrier.
Keep outage diagnostics in the configured fixture. An unconfigured module does
not expose the same screen, so its absence test must not wait for `tts-blocked`.
Do not restore unconditional wizard or voice-settings visibility to satisfy an
unconfigured fixture.

`e2e/universalSearch.e2e.test.ts` verifies focus against the installed published
UI, including the exact mobile palette opener after Escape. Keep that assertion:
a hidden or inert opener is not a valid focus destination. The owner regression
must mount the full App with the real Sidebar, palette and styles; testing the
Sidebar alone misses its interaction with palette navigation. Selecting another
result or a result in the current chat must close the drawer and leave focus
outside hidden/inert content, including when only the URL query changes.

The installed Core UI 1.5.31 source is
`14b837d944b2377e84d6411b9e52111164280697` (see the installed
`release-source.json`). Its Shell DOM regressions map the remaining chat-only
requirements to
`App.analytics`, `App.applications`, `AccountPage`, `App.chat` and `ChatColumn`:
Analytics absence/outage, deployment-filtered product navigation and tariff rows,
storage reads gated by machine access, TTS presence, and first-run state without
voice onboarding. `App` supplies TTS configuration separately from health to
ChatColumn. Owner `sidebarFocus` and `paletteFocus` browser regressions cover focus
outside the hidden mobile sidebar; settings/sidebar checks target 1440×900 and
360×800, while the full-App palette matrix covers 360×800 in both themes. The
SISL-767 acceptance also asserts that the saved answer remains visible without
TTS. Server model notice coverage remains in
`apps/server/src/turns.modelNotices.test.ts`: deployment-projected inherited models
produce no warning, while explicit overrides and transport errors retain notices.

### Contract consumer diagnostics

`contracts-release.test.mjs` runs a real peer conflict with local tarballs and an
isolated offline cache under `npm_config_loglevel=silent`. The subprocess helper
forces `npm --loglevel=error` and captures both output streams, so the report
retains ERESOLVE details and the next consumer still runs. See
[contract pin release](deploy.md#contract-pin-release).

### Shared chat exact-artifact acceptance (U10)

Keep only vendor archives referenced by repository package manifests/lockfiles, owner/snapshot/UI inventories (`asset`), or scripts; `vendor-archives.mjs` supplies the same fail-closed reachability check for `test:tooling` and all pin cleanup paths, which remove replaced archives only after successful reference updates and disappearance of the last consumer.

For S4 browser consumers, `scripts/core-contracts-release.mjs` packages the
committed Shared contract at the explicitly supplied release version with bounded
Identity `>=1.4.2 <1.7.0` and SDK `>=1.2.0 <1.4.0` reviewed ranges in provenance; published peers are optional and non-binding (`*`). The committed Core
lockfile must contain a reviewed Identity version (1.5.1, 1.5.2, 1.6.1, 1.6.2, 1.6.3 or 1.6.4)
and SDK 1.2.0. Other peer versions remain exact in provenance.
The packaging regression reads the lockfile at HEAD. Run
`node --test scripts/core-contracts-release.test.mjs` after committing an Identity
pin so the test exercises the new baseline.
The pinned Identity 1.6.4 archive (`a4d4f84c90e9f317500425b6b72ca3a69f54efba`)
requires Shared `>=0.1.45 <0.2.0`. Its lock metadata must retain that minimum.
Core's linked Shared workspace and existing legacy chat consumer overrides use
0.1.45, aligned with the published Shared archive from ancestor
`e5d9748f8aa4c9133fa56963f182ce42d7777225`; changing an archive version alone does
not update the workspace. Review the actual pinned archive before accepting a new
Identity baseline. The regression rejects an unreviewed 1.6.x version even inside
the recorded range. Clean `npm ci --strict-peer-deps` verifies the composition. Version 0.1.11 is the release-tool
test fixture, not a fixed publication version.
The release-tool test checks the packed manifest and source commit. Run it again
after committing a baseline pin change because it packages committed `HEAD`.
Consumer owners must install and gate against the actual released archives without
disabling npm peer resolution.

Release composition replaces owner archive identities in the lockfile, but does
not regenerate an archive's transitive dependency metadata. When those dependencies
change, refresh that exact pinned archive with
`npm install --package-lock-only --ignore-scripts --save-dev '<package>@<pinned-url>'`
for a root development dependency, review the lockfile delta, then run `npm ci`.
For Runner 0.3.8, the lock entry must require runner-contracts 0.1.3; retaining
the old 0.1.2 edge makes npm look for that private package in the public registry.
Do not bypass peer resolution or replace the immutable URL with an unpinned range.

A passing owner-overlay system run does not prove that npm can install a new
Core composition. The owner fixture installs the pinned Core lockfile first,
then extracts the candidate package into `node_modules`; this extraction does
not resolve the candidate's peer dependencies. Validate the composed lockfile
with ordinary `npm ci`, with peer resolution enabled, before the Core gate and
installed-owner system acceptance. Check peer ranges against the version of the
package actually resolved by Core, including linked workspaces. A separately
published archive version does not change the linked workspace's version.
Historical runtime exports raised versions in the archive only; align the
workspace metadata with its verified published capabilities and update incompatible
consumer peers through reviewed immutable owner releases. Do not lower capability
requirements or use npm overrides, `--force`, or `--legacy-peer-deps` to conceal
a composition mismatch.

When immutable pin application leaves stale workspace or owner metadata in the
lockfile, compare those entries with the workspace manifest and verified archive
manifests. Correct only the mismatched version/dependency fields, preserving
resolved URLs, integrity and the rest of the graph. Then run ordinary
`npm install --package-lock-only --ignore-scripts --strict-peer-deps` and
`npm ci --strict-peer-deps`; review the resulting lock delta. This bootstrap
does not replace npm resolution or authorize unrelated dependency updates.

Reader upload acceptance must cover the complete MCP transport, not only the
decoded file validator. An 8 MiB file produces a larger base64/JSON envelope:
the embedded SDK transport and shared MCP route both need the finite 16 MiB
command limit. The decoded file limit remains 8 MiB, and unrelated preview
routes retain their smaller body limit. The owner's native Chromium test
accepts the exact boundary and rejects one additional decoded byte even when
both payloads have the same encoded length, preserving the previously selected
file. Core's installed-owner system gate exercises the actual pinned transport.

The current S3 provider inventory, `deploy/s3-provider-artifacts.json`, must also
match Identity, Billing, Runner and runner-contracts owner pins. Composition does
not rewrite this inventory automatically. Update its artifact identity fields from
the verified owner manifests while retaining task/interface annotations. The
existing S3 artifact check validates archive provenance, consumer locks and tool
pins; a stale row downloads the obsolete archive and fails both consistency and
unused-archive checks.
`scripts/a07-composition.mjs` separately fixes the reviewed source commits used
by loopback acceptance. Advance its exact owner SHAs with a reviewed provider
release, then rerun `scripts/a07-acceptance.test.mjs` and the S3 negative preflight
checks. Keep explicit source verification; do not replace it with whichever
commits happen to appear in the inventory.

The Core Shared workspace exposes the same `./*` and `./*.js` source subpaths as
the published contracts. Embedded Identity 1.5.1 and 1.5.2 use those public subpaths;
its standalone owner gate cannot detect missing exports in Core's local workspace.
The release-tool test imports both forms, and Core typechecking covers the installed
owner consumer against the workspace contracts.

`dependency-snapshots.json` pins the 13 supplied S2 owner archives by package,
version, source commit, SHA-256 and npm integrity. Content-addressed archives live
in `vendor/`; package manifests and the lockfile select the same builds. Core's
Shared workspace is version 0.1.45; the consumer fixture separately extracts the
published Shared 0.1.10 archive, without aliases to workspace source.

`npm run gate:shared-chat` verifies archive provenance, installed package bytes,
and the complete Desktop renderer against Core UI's file manifest. It then runs
public package adapters against Core's real settings routes, SQLite repository
and WebSocket dispatcher. Checks cover Make selection lifetime, Reader resource
scope/ownership, independent runtime disposal, shared settings/conflicts, local
device preferences, wire commands, stream/queue/error routing and reconnect.
The transport test binds only the first `DELIVERY_PORTS` port when a delivery
attempt is present and closes its server/sockets in teardown.

Evidence is written to `$DELIVERY_ATTEMPT_ROOT/artifacts/shared-chat/acceptance.json`
(or `artifacts/shared-chat` outside delivery), with the snapshot digest, Core
source/lock digest, individual check exit codes and logs. A failed or missing
check is never converted to acceptance. `gate:system` runs this check before the
existing owner suites and derives their source commits from the snapshot. The
existing committed-Core requirement for those owner suites remains in force.
`gate:all` continues to own real browser integration; `gate:performance` retains
route measurements. For the temporary release policy from 2026-09-29, Electron
application E2E is opt-in with `VC_ELECTRON_TESTS=1`; default Core gates still
measure and enforce all Web route budgets, while the combined baseline comparison
is unavailable for a Web-only report. The Electron onboarding E2E is skipped by
default. Restore the full Web/Electron gate with `VC_ELECTRON_TESTS=1` after the
Electron suite is reinstated. This boundary suite does not replace owner UI
parity/accessibility tests or deployed-version commissioning.

The U10 sandbox run passed the three artifact tests and the two local
host/resource/settings checks. The socket check encountered loopback `EPERM` on
allocated port 23000. Offline installation could not obtain the new xterm peer
packages, and the registry DNS was unavailable. Full installation and release
gates therefore require the supervisor; these observations are not a passed
release or production acceptance record.

Core UI unit/DOM tests, Storybook, accessibility fixtures, lazy-screen recovery, panel-loader fixtures, VPN component QA and release-center component QA belong to `sislex/sislexa-core-ui`. Its affected gate runs complete ownership groups plus reverse-import consumers and shell integration; common host state, CSS and dependency changes select all groups. Generic library tests remain in `sielexa-ui`.

Core retains real API/browser integration (including route read-cache behavior in `e2e/routeResources.e2e.test.ts`) and Web/Desktop route budgets. The full Core gate typechecks/tests Core workspaces, verifies product panels and the pinned Core UI artifact, then measures public browser integration. There is no React, renderer or Storybook source build in Core. `test:storybook` remains a compatibility command that verifies the published artifact; actual component QA runs in the UI owner.


Baseline before the test-gate scope optimization, measured on the local MacBook Air M2: the full UI owner gate completed in 225 seconds; the full Core branch gate completed in 505 seconds, including route budgets and 104 API/browser integration cases. These are observed times, not CI SLAs. The Core log splits those 505 seconds into 6.11 seconds for typechecking, 115.30 for workspace/root tests, 0.97 for artifact verification, 171.93 for route budgets and 210.14 for remaining API/browser E2E. Browser work therefore accounts for about 76% of this full branch gate. The `gate:all` stage itself took 294.49 seconds; the branch gate added the remaining catalog E2E afterward. This full-fallback sample does not establish the duration or selection of a typical small development diff. The fixed-hardware Admin benchmark still requires its Linux/AMD EPYC baseline host; local native Electron integration passed without replacing that baseline.


## Route-resource diagnostics

`e2e/routeResources.e2e.test.ts` exercises the pinned Core UI against an isolated
Core server under network throttling. A cold-route timeout now includes pending
request paths and recent API reads. For a local consumer reproduction only,
`CHAT468_WEB_DIR` can select a copied, built browser artifact; normal gates keep
the immutable installed `@sislexa/core-ui/web` default. Re-run against the final
published pin before accepting a release. The public-chat quota error-body fix
was reproduced this way without importing owner source or weakening network
settling checks.

## Extracted application test ownership

Detailed Reader browser scenarios now live in `system-tests/` in `sislex/playwrightreader`
and `sislex/webreader`. Make/Image Studio shell layout scenarios belong to
`sislex/sislexa-core-ui/system-tests`, because the shell owns responsive splits,
navigation and composer geometry. Core's `e2e/toolIntegration.e2e.test.ts` retains
four authenticated published-panel loading checks. `webReaderProject` and
`webReaderOwnProject` remain Core consumer checks for remote authentication and
the Core project-resource bridge. No product scenario is silently skipped.

Core's `scripts/system-gate.mjs` prepares Chromium once and passes the absolute
browser cache path to installed owner tests. Preparation failure stops the run
before owner commands execute.

Owner `test:system` uses a pinned Core commit as an isolated fixture and overlays
a freshly built owner package. `gate:release`/`pack:release` include it. Core
`gate:system` uses `system-tests/owners.json` to run those owner-maintained scenarios
against the exact dependency artifacts in its own lockfile; `gate:release` runs the Core gate, Web/Desktop performance budgets, then that matrix. Development gates never fetch owner source.
Owner checkouts live outside the Core checkout, in
`~/.cache/sislexa/system-owners/<checkout hash>/<owner>/<commit>` (override with
`SISLEXA_SYSTEM_OWNERS_DIR`): delivery task workspaces reject nested Git
repositories. Each owner's Core fixture (`.cache/core-system/<commit>`) is seeded
by a shallow fetch from the local Core checkout instead of GitHub. Interrupted
fetch residues (`shallow.lock`, `tmp_pack_*`) are cleaned only when no Git process
runs; process inspection is skipped when there is no residue to clean.
The shallow owner fetch from GitHub is retried up to four times (5/10/20 s
backoff) only for transient transport failures (`fetch-pack`, unexpected
disconnect, early EOF, RPC failed, remote hang-up, DNS, connection reset/timeout,
HTTP 5xx); residues are cleaned between attempts and other failures stop at once.
An identified Git process takes diagnostic precedence over unknown process rows;
unknown rows still prevent cleanup when no Git process is identified.
Caches store installed fixtures, not successful-test results. No sibling checkout
or production service is required. See `docs/plans/browser-test-ownership.md`.

Visual-enabled Reader acceptance must observe the displayed Chromium image:
visible, refreshed after navigation or page input, and decoded with positive
dimensions. A capable host receives `GET /frames` as NDJSON and need not issue
future `POST /screenshot` requests. Control ownership is asserted separately,
because changing control alone need not change page pixels. These scenarios
remain in the Web Reader owner. Keep `VC_VISUAL_ARTIFACTS` enabled for release
acceptance and inspect the trusted-origin and manual-control PNGs alongside the
exact Core/owner source result; disabling visual capture does not validate its
readiness path.

After the ownership split, complete local Core gates passed in 321.24s and 258.12s
(latest: 4m18s): 2302 server tests and 41 functional browser cases passed, with existing
opt-in skips preserved. The separately verified Web/Desktop budgets took 167.97s.
All 67 moved assertions passed in their owners. These workstation timings vary
with load; no cached success or weakened threshold is used.

Agent runtime/protocol/installer and device-client tests now belong to `sislex/agent`;
Desktop migration/configuration/packaging and real Electron setup smoke belong to
`sislex/desktop`. Core consumes their pinned artifacts and retains host/server
integration tests. Core no longer installs or builds a local Electron application;
its browser harness uses its own pinned Electron, published Desktop preload and the Core UI renderer.
The Core production installer syntax tests remain here.

Reader integration input uses locator-relative hover/click actions, which wait for
the streamed frame layout to settle. Absolute mouse coordinates raced panel layout
and caused the wheel check and subsequent stateful cases to fail. Diagnostic captures
wait for a decoded frame, not the obsolete HTTP screenshot poll.
`VC_VISUAL_FAILURE_ARTIFACTS` saves failure evidence without adding successful-step
screenshots or changing their timing.


Identity owns 29 authentication/device regressions and the standalone session UI
filter/390px browser checks. Core retains CORS, legacy Core schema migration,
admin orchestration, resource isolation and WebSocket session propagation checks.
Reader UI owns address-scheme normalization and BrowserInput DOM tests (PRs #9/#10).
Identity PR #13 owns the plain login accessibility case; UI repository PR #6 owns
the eight generic accessibility-helper cases. A public function imported
from an owner archive does not make an internal unit test a Core integration test.


Core no longer owns the 18 standalone Web Reader proxy/recorder Chromium suites.
They live in `sislex/webreader/e2e` with the original cases and fixtures, recorded
in `e2e/migration.json`; the owner's mandatory gate builds its recorder and runs
all 688 browser cases without a Core checkout. Web Reader PR #3 passed typechecks,
885 workspace tests, builds and the full browser suite before Core removed copies.
Core retains the five tests that exercise Core server/WS/project-resource/browser
orchestration across Reader boundaries. Public bridge tests are Core's responsibility.

Make, Image Studio, both Readers and Identity now discover and check their own UI
stories in their repository gates. Core's Storybook, axe shards and required-story
matrix cover Core-owned modules only; they never glob those installed applications'
stories. Core admin examples still use public Identity widgets and their styles.
The original three Image Studio story re-export shims are removed. Owner story
checks preserve the shared serious/critical axe policy and mandatory product states.

Compatibility workspaces and their delegation runner are removed. Core compiles
its actual consumers and tests public bridges; owner unit/typecheck/browser gates
run before owner releases. Browser Runner's 978 cases, its 10 contract cases,
Make's 51 pure-helper cases and Recorder's 18 protocol/scenario cases remain in
the owner repositories before their Core copies are removed. Core artifact checks
reject altered manifest provenance or entry/style bytes and preserve owner versions.

Core's full browser gate now includes the retained sessions, settings, projects
and Git pane suites. A scheduling guard prevents retained `*.e2e.test.ts` files
from becoming orphaned when an external catalog entry loses its local paths.
The settings suite resolves Electron's exported executable path and uses Xvfb
only on Linux without DISPLAY; selected settings gates use the Core Electron dependency. The Core sessions fixture
sets `onboarded: true` before opening its deep link so delayed first-run overlays
cannot intercept session-revocation clicks. Missing web assets fail this suite
explicitly rather than skipping its three integration cases.

`npm run qa:voice-live` runs the preserved real microphone → Whisper → LLM → TTS
acceptance and degraded-speech/text recovery scenario separately. Build the Core
web client first; provide `VC_QA_STT_URL/TOKEN`, `VC_QA_TTS_URL/TOKEN` and
`VC_QA_LLM_URL/TOKEN` for authorized services with an installed Whisper model and
logged-in CLI provider. On a deployment host it can discover local runner
containers instead. Missing services fail explicitly; the ordinary gate does not
claim live-provider acceptance. Artifacts live in `artifacts/onboarding/`.

The embedded LLM Runner remains tracked in the extraction completion plan;
this increment is not final completion.

## Проверки Reader frontend

`frontend-quality.mjs` включает оба пакета в graph, exports/CSS/lazy/story matrix, а `affected-check` знает их как отдельные workspaces. Корневые `frontend:typecheck` и `frontend:test` запускают пакеты отдельно; `verify:frontend` затем выполняет web build, bundle gate, Storybook build и desktop web build. Наличие команд в gate зафиксировано кодом, но KB не утверждает, что конкретный merge SHA прошёл их, если результат запуска не сохранён.

## Установка зависимостей

Корневой `npm install` обслуживает `packages/shared`, `packages/ui`, `apps/llm-runner`, `apps/server`, `apps/web`, `apps/agent`. `apps/desktop` и `apps/agent-tray` устанавливаются отдельно из-за Electron/native ABI и собственных lockfiles.

`apps/login-application` also has its own `package-lock.json` and is outside
root workspaces (`applicationCatalog.ts` lists an empty `workspaces` array for
this application). Install it with `npm ci --prefix apps/login-application`.
A shared-protocol diff selects all three Electron applications in `gate:fast`;
missing their separate dependencies produces TS2307 for `electron` and
`electron-vite` even after a successful root install.

Не переносить Electron-пакеты в workspaces без отдельного решения миграции: корневой hoisting способен подменить native module сборкой под другой runtime.

## Development

`npm run dev:web` через `scripts/dev-web.sh` совместно запускает Fastify на `:8787`, основной Vite-клиент на `:5273` и standalone `@voicechat/web-recorder` на `:5274`. Скрипт регистрирует PID только этих трёх процессов; при штатном завершении любого из них, `EXIT`, `INT` или `TERM` он останавливает остальные. Обычно этот lifecycle принадлежит пользователю; автоматизированный агент не должен оставлять второй server на тех же портах. Для диагностического запуска использовать другой `PORT` и временный `VC_DATA_DIR`. Порты dev-режима вынесены в окружение (`apps/web/vite.config.ts`): `VC_WEB_PORT`, `VC_API_PORT`, `VC_RECORDER_PORT` — значения по умолчанию прежние (5273/8787/5274), поэтому обычный `dev:web` не меняется, а второй сеанс рядом с чужим поднимается без правки конфига: `PORT=8801 VC_DATA_DIR=… npm run -w @voicechat/server dev` плюс `VC_WEB_PORT=5299 VC_API_PORT=8801 npm run -w @voicechat/web dev`. Прокси Vite при этом смотрит на выбранный порт API — без переменной он остался бы на 8787 и второй клиент молча работал бы с чужим сервером. Те же три переменные теперь читает и сам `scripts/dev-web.sh` (значения по умолчанию прежние), и `apps/web-recorder/vite.config.ts`: до этого скрипт хардкодил порты в сообщениях и в `wait_port`, а recorder — свой `5274` и прокси на `8787`, поэтому целиком `npm run dev:web` на других портах не поднимался — backend вставал на новый порт, а скрипт ждал готовности старого и падал по таймауту.

Для проверки уже собранного Web Reader на одном origin отдельные Vite-процессы не нужны: сервер запускается через `node_modules/.bin/tsx apps/server/src/index.ts` с `HOST=127.0.0.1`, свободным `PORT`, временным `VC_DATA_DIR`, `VC_ADMIN_PASSWORD` для тестового пользователя и абсолютными `VC_WEB_DIR=<repo>/apps/web/dist`, `VC_WEB_RECORDER_DIR=<repo>/apps/web-recorder/dist`. Для полного браузера отдельно запускается `apps/browser-runner/src/index.ts` на другом порту с временным `VC_BROWSER_DATA_DIR` и общим `VC_BROWSER_RUNNER_TOKEN`; сервер получает `VC_BROWSER_RUNNER_URL` и `VC_BROWSER_PREVIEW_BASE`, а раннер — `VC_BROWSER_PREVIEW_ORIGIN` с адресом сервера. Для страниц настроек также нужен TTS Runner (`VC_TTS_RUNNER_URL`/`VC_TTS_RUNNER_TOKEN` у сервера): `/api/tts/voices` и `/api/tts/catalog` запрашиваются при открытии UI, даже без синтеза речи; без сервиса стенд получает HTTP 500, которые Reader отображает как сетевые ошибки вложенной страницы. После изменения UI требуется новая сборка и reload. При проверке HTTP с DNS-алиасом Chromium адрес диагностики нужно брать от origin самой вкладки или использовать `https://app.internal/api/preview/diagnostics`: другой loopback-host не становится доверенным только потому, что ведёт на тот же процесс. Вложенный проект по `app.internal` имеет отдельную cookie-сессию; форму его входа заполняют тестовым пользователем отдельно от внешнего Reader.


**Параллельные чекауты монорепо** (несколько задач одновременно) — `git worktree add ../voiceAIChat<N> -b <ветка>`: общий `.git`, отдельное рабочее дерево. Одну ветку нельзя открыть в двух чекаутах сразу — для параллельных задач это и нужно. `node_modules` не разделяются, `npm install` нужен свой; `.env` в `.gitignore`, поэтому копируется руками. Разводится три вещи, иначе сеансы дерутся: порты (`PORT`, `VC_API_PORT`, `VC_WEB_PORT`, `VC_RECORDER_PORT`), каталог данных (`VC_DATA_DIR` — по умолчанию `~/.voicechat-server` общий для всех чекаутов на машине, несколько серверов в одну SQLite) и `VC_PUBLIC_URL` (ссылки писем ведут на Vite своего чекаута). Тяжёлые артефакты дублировать не нужно: `VC_WHISPER_CLI`, `VC_MODELS_DIR`, `VC_PIPER_BIN`, `VC_PIPER_VOICES_DIR` в `.env` дополнительного чекаута указываются на основной — `dev-web.sh` перебивает их только если найдёт файлы локально, а в чекауте без `apps/desktop/node_modules` и `.venv-piper` их нет. Там же был скрытый дефект: `[ -f "$X" ] && export ...` под `set -e` возвращает 1 и роняет скрипт, когда артефакта нет; в основном чекауте файлы есть, поэтому дефект не проявлялся, и починен добавлением `|| true`.

Развёрнутые на этой машине чекауты (`git worktree list` покажет актуальный набор; `.env` каждого в `.gitignore`, поэтому таблица — единственное место, где раскладка записана):

| Каталог | Ветка | API | Web | Recorder | `VC_DATA_DIR` |
|---|---|---|---|---|---|
| `voiceAIChat` | `main` | 8787 | 5273 | 5274 | `~/.voicechat-server` |
| `voiceAIChat1` | `work1` | 8797 | 5283 | 5284 | `~/.voicechat-server1` |
| `voiceAIChat2` | `work2` | 8804 | 5293 | 5294 | `~/.voicechat-server2` |
| `voiceAIChat3` | `work3` | 8814 | 5303 | 5304 | `~/.voicechat-server3` |

Каталог данных каждого дополнительного чекаута — копия основной БД на момент создания, а `models` внутри — симлинк на `~/.voicechat-server/models`: 465 MB моделей Whisper/Piper не дублируются. Заводя ещё один чекаут, бери следующую свободную десятку портов и проверяй `lsof -nP -iTCP:<порт> -sTCP:LISTEN` — забытый чужой сеанс займёт порт молча.

`scripts/dev-web.sh` читает `.env` из корня (`set -a; . .env; set +a`) сразу после `cd`. До этого `.env` подхватывал только docker compose, и `VC_SMTP_URL`/`VC_MAIL_FROM`/`VC_PUBLIC_URL` в dev не действовали — письма молча уходили в лог вместо SMTP. Следствие: значения с пробелами и `<` в `.env` обязаны быть в кавычках (`VC_MAIL_FROM='sislexa <no-reply@localhost>'`), потому что файл именно исполняется шеллом, а не парсится.

**Стенд «ядро + канбан» для e2e страниц проекта** (`e2e/kanbanStand.ts`). Проекты,
доску и приглашения обслуживает сервис `sislexa-kanban`, в ядре его нет, поэтому
`e2e:projects` и `e2e:git` поднимают: временный Postgres (`docker run postgres:16-alpine`
на свободном порту или готовый `VC_E2E_DB_URL`), ядро с `VC_KANBAN_MODE=remote` (миграции
общей базы — у ядра, поэтому оно стартует первым) и процесс канбана
`src/kanban/standalone/index.ts` из чекаута того коммита, который закрепил compose
(`SISLEXA_KANBAN_IMAGE`). Чекаут — `SISLEXA_KANBAN_SOURCE`, иначе кэш
`npm run e2e:kanban-stand` (`scripts/kanban-stand-prepare.mjs`: `~/.cache/sislexa/kanban/<коммит>`
или `VC_E2E_KANBAN_CACHE`, клон по коммиту и `npm ci`; после каждой подготовки кэш оставляет
`VC_E2E_KANBAN_CACHE_KEEP` (по умолчанию 3) последних по использованию чекаутов — время использования
хранит маркер `.sislexa-e2e-ready`), иначе соседний `../sislexa-kanban`.
Деревья сравниваются с закреплённым коммитом (merge-коммит с тем же содержимым подходит;
`SISLEXA_KANBAN_SOURCE_ANY_COMMIT=1` снимает проверку). Since 2026-11 these suites are
release-only (see "Development and release scope of the full gate"). `scripts/browser-gate.mjs` готовит
кэш перед этими сьютами сам; если стенд поднять нельзя (нет core-ui, docker, чекаута или
закреплённого коммита), сьюты пропускаются и печатают причину. `VC_E2E_STAND_LOG=1` выводит
логи обоих процессов. Письма приглашений шлёт канбан, поэтому SMTP-приёмник получают оба.
Если `TMPDIR` длиннее 40 символов (merge-раны задают его внутри merge-клона), `browser-gate.mjs`
запускает сьюты с коротким каталогом `/tmp/vc-e2e-*`: `tsx` открывает IPC-сокет
`$TMPDIR/tsx-<uid>/<pid>.pipe`, а macOS ограничивает путь сокета 104 байтами — обрезанные пути
совпадали, и второй процесс стенда падал с `EADDRINUSE` («Канбан завершился с кодом 1»).
Кнопка «+ Новый проект» видна раньше, чем раздел догрузил данные канбана: окно открывается
повторным кликом до появления диалога, иначе первый сценарий нестабилен.

**E2E раздела «Проекты» — `npm run e2e:projects`** (`e2e/projects.e2e.test.ts`,
реальный Chromium, как у Make), на стенде выше со **встроенным SMTP-приёмником** на
соседнем порту: Mailpit для прогона не нужен. Покрывает то, чего не видит jsdom: каскад
нативных селектов типа, короткую доску «Общего проекта», отсутствие вкладки
«Релизы» у выключенной подсистемы, письмо приглашения и переход по ссылке из него
до входа, а также человеческий текст отказа гейта. Разбор письма — по base64-
блокам: multipart со склеенными заголовками декодируется в мусор. Шесть сценариев,
включая приём приглашения из сайдбара вторым пользователем и отказ по чужой
ссылке. **Ловушка setup:** онбординг — настройка пользователя, а не приложения;
у только что созданной учётки его оверлей перекрывает сайдбар, и клик не доходит
до кнопки. Каждому пользователю в тесте нужен свой `PUT /api/settings` с
`onboarded: true`. Пароль в `POST /api/admin/users` не должен содержать логин —
политика такие отклоняет.

Project creation also requires an online machine in the host UI (`App.tsx`,
`requireMachine`). The Projects E2E fixture currently starts no companion, so
clicking “New project” opens the device connection dialog instead of
`new-project-dialog`. A missing name-field timeout in this setup is followed by
cascading missing-project failures; it does not establish a project-form defect.
Provide an online test companion before treating this suite as delivery evidence.

**Ловушка: брошенный `tsx watch` без `VC_DATA_DIR` правит базу по умолчанию.**
`npm run -w @voicechat/server dev` — это `tsx watch`: процесс перезапускается на
каждом изменении серверных файлов и при старте прогоняет `migrate()`. Если у него
не задан `VC_DATA_DIR`, он работает с `~/.voicechat-server` — то есть чужая
незакрытая сессия молча мигрирует основную dev-базу под код, который сейчас
редактируют. Найдено на практике: таблицы новой фичи появились в базе до того,
как её кто-либо открывал намеренно. Миграции идемпотентны и данные не портят, но
диагностический запуск обязан задавать и `PORT`, и `VC_DATA_DIR`, а брошенные
процессы — гаситься: `pgrep -f "tsx.*src/index.ts"` показывает их,
`ps -Eww -p <pid>` — с каким каталогом данных они работают.

**Мобильная раскладка — `scripts/mobile-shots.mts`** (Playwright, вьюпорт 390×844).
Окно браузера в автоматизации не всегда поддаётся ресайзу (полноэкранный режим
macOS), поэтому телефонный вид проверяется headless-прогоном. Скрипт делает
скриншоты ключевых экранов и печатает две вещи, которые глазами ловятся плохо:
горизонтальный вылет (`scrollWidth > clientWidth`) и цели нажатия ниже 32px.
Порог целей — **40px и он падающий** (`process.exitCode = 1`, переопределяется
`VC_SHOTS_MIN_TAP`): регресс раскладки виден сразу, а не «когда кто-нибудь
посмотрит скриншоты». Цель считается **эффективной**: чекбокс 20px внутри
40px-подписи нажимается по всей подписи, ругаться на него — ложная тревога, поэтому
берётся ближайший предок `label`/`button`. В отчёте печатается класс обёртки — без
него селектор для починки подбирается вслепую. Ловушка CSS: у строчного элемента
`min-height` не действует вовсе, поэтому подписи-фильтры пришлось перевести в
`inline-flex`.

Запуск при поднятом dev-стеке: `VC_SHOTS_USER=… VC_SHOTS_PASSWORD=…
VC_SHOTS_PROJECT=<id> VC_SHOTS_INVITE=<token> npx tsx scripts/mobile-shots.mts`.
Ловушка, на которой скрипт сам споткнулся: у выехавшего за экран сайдбара элементы
остаются «видимыми» для Playwright (ненулевой размер) — судить надо по координатам
(`getBoundingClientRect().left >= 0`), а не по `isVisible()`.

**Локальная проверка почты** — Mailpit в отдельном контейнере, вне `docker-compose.yml` проекта: `docker run -d --name vc-mailpit -p 1025:1025 -p 8025:8025 axllent/mailpit`, затем `VC_SMTP_URL=smtp://localhost:1025`. Наш минимальный SMTP-клиент проходит реальный путь (EHLO → без STARTTLS → без AUTH → MAIL FROM → DATA), письмо видно на http://localhost:8025 и читается через `GET /api/v1/messages`. Это инструмент гейта: у внешнего провайдера есть лимиты, задержки и спам-фильтры. `VC_PUBLIC_URL` обязателен и указывает на origin **интерфейса** (в dev — порт Vite), потому что ссылка письма — hash-маршрут UI; с портом API она не откроется.

Server запускает исходники через tsx. Основной Web dev proxy сохраняет same-origin семантику API и WebSocket и направляет весь prefix `/web-recorder/`, включая вложенные assets, на Vite recorder-а `http://127.0.0.1:5274`; поэтому recorder доступен через origin `:5273`. Агент для разработки запускается `npx tsx apps/agent/src/index.ts --server ws://host:8787/agent --token ...`.

## Full gate scope after extraction

At Core commit `e96c10c3`, the root `gate:all` script runs workspace typechecks,
root script tests and workspace tests, owner frontend artifact verification, Web
build, Core Storybook build, an unconditional `npm ci --prefix apps/desktop`,
Desktop build, and `frontend:route-gates`, in that order. `build:frontends`
verifies published owner manifests, provenance and asset integrity; it no longer
compiles owner applications. An owner archive and its embedded frontend may have
independent versions. Core binds the owner package name to the application catalog
and its version to the adjacent release provenance, while binding the frontend
manifest version to the embedded package next to its `dist` directory. The
frontend and owner source commit must still match, and every entry/style asset
must retain its published integrity. Owner unit suites are outside Core workspaces.
Core keeps bridge and host integration tests for those applications.

A direct `gate:all` invocation differs from the full fallback of `gate` or
`gate:fast`: `scripts/application-gate.mjs` first runs `gate:all`, then runs the
catalog E2E union (17 files at this revision). The union overlaps the three-file
`frontend:route-gates` command in `e2e/applicationFrontend.e2e.test.ts`, so that
suite runs twice on the full fallback. Direct `gate:all` does not run all catalog
E2E files. Root workspace commands also exclude the three Electron applications;
Desktop build/browser checks are present, but their standalone unit/typecheck
commands are not part of this script.

Route measurement consumes the existing Web/Desktop builds rather than rebuilding
them. `scripts/measure-routes.mjs` inventories both outputs using synchronous gzip
level 9 and Brotli quality 11, then measures cold/warm routes and navigation in
Chromium and Electron. Its explicit five-second settling waits total 100 seconds
on a successful run, before startup, navigation, compression and other checks.
These are structural costs, not a measured current total gate duration. Safe
optimization candidates are removing the overlapping E2E scheduling, validating
cached Desktop dependencies against the lockfile/runtime, and caching compressed
asset sizes by content hash and compression settings. Removing Core bridge
coverage or reusing unvalidated stale route inventories would weaken the gate.

## Development and release scope of the full gate

Development gates (`gate:quick`, `gate:task`, `gate`/`gate:fast`, `gate:all`,
promotion and merges) and the release regression (`gate:release`) differ in two places:

- **Kanban-stand browser suites.** `e2e/projects.e2e.test.ts` and
  `e2e/gitPane.e2e.test.ts` test Kanban-owned pages and each boots
  Postgres-in-Docker + Core + Kanban + Chromium (`e2e/kanbanStand.ts`).
  They are `RELEASE_ONLY_BROWSER_FILES` in `scripts/browser-gate.mjs`:
  `test:browser` (development `gate:all`) skips them, `test:browser:release` runs
  them. `planApplicationChecks` moves them from `e2eFiles` into `releaseE2eFiles`
  unless the diff edits the suite file itself; `gate:release` restores them
  (`gate:all -- --release` on full mode, `plan.release` on narrowed mode).
  The stand proves Postgres readiness by a `select 1` over TCP through the
  published port (the entrypoint's init server answers `pg_isready` on the unix
  socket and is then restarted); the projects suite's `beforeAll` has a 180 s budget.
- **Root tooling tests.** `test:tooling` is the complete chain (release, `npm test`).
  Development `gate:all` runs `test:tooling:dev` — `packages/kb-tools`, gate planners
  (quick/task/application/full/browser/merge/release/promotion gates, test-files,
  task-tests, affected-check), pins, frontend artifact/route tooling and the
  `scripts/prod` Python checks — plus `relatedTooling` suites of changed
  `scripts/` files (a changed `scripts/<name>.mjs` selects its sibling
  `<name>.test.mjs` and every tooling test importing it). Release/stand/operator
  suites (release-train*, dev-stand*, vendor-*, *-release, component-*,
  operations-*, long-run, stand-diagnostics, system-gate, shared-chat/s3
  artifacts, application-deploy, `gate:a07`) therefore run in development only
  when their script changes. If `full-gate.mjs` cannot compute the diff against
  `origin/dev` (fallback `origin/main`), it runs the complete chain.
  The narrowed application plan (`plan.tooling`) does the same:
  `test:tooling:dev` plus related suites, complete `test:tooling` under `plan.release`.

Both inventories remain in `package.json` as a quoted chain passed to
`scripts/tooling-tests.mjs`. It splits independent top-level parts and starts
all of them together, then waits for all results (a failure does not cancel
siblings). The first TS Node group is distributed across three pools with
`--test-concurrency=4`. The environment Python suite is partitioned into four
processes using `TOOLING_TEST_SHARD=index/4`; its loader and the runner regression
verify that the partitions cover every original case exactly once. Other Python
parts, KB tools, the second Node group and release A07 run alongside those pools.

Related suites enter the same runner through `--extra`, deduplicated against
the inventory. Each part gets a private temporary `HOME`/`SISLEXA_HOME` outside
the checkout, with `DELIVERY_ATTEMPT_ROOT` and `NODE_TEST_CONTEXT` cleared.
Node reports use distinct paths in a unique `artifacts/gate-timings/tooling-*`
directory; cleanup follows collection of every result. Python failures record
the invoked Python test file. `[tooling:timing]` identifies each part and
`[tooling:file]` reports Node file durations. Direct failure output includes the
failed part names and `GATE-FAILED-TESTS`. Parent gates consume the aggregate report.
Nested fixture failure markers are escaped in diagnostic output. Only structured
reports select failed files for retry.

The initial m6 profile on 2026-12-09 found `dev-stand-local.test.mjs` at 51.7 s,
`browser-ui-release.test.mjs` at 32.1 s, `release-train-run.test.mjs` at 22.3 s
and `application-build.test.mjs` at 10.4 s. Independent local-stand and UI-delivery
scenarios now run with concurrency three; controlled deployment scenarios in
`affected-check.test.mjs` do likewise, with the SIGKILL observation kept serial.
For the package-script-only diff, `gate:quick -- --base 7b170cf64` measured
19.13 s total / 18.80 s tooling; `gate:fast` measured 19.22 s / 18.96 s.
A broader gate measured 29.96 s tooling and 61.31 s total, with server tests
at 49.09 s. These are measurements of those scopes, not a bound for loaded hosts.

## Матрица проверок

| Область | Typecheck | Tests | Дополнительно |
|---|---|---|---|
| shared contract | `npm run -w @voicechat/shared typecheck` | `npm run -w @voicechat/shared test` | consumers при изменении публичного типа |
| server | `npm run -w @voicechat/server typecheck` | `npm run -w @voicechat/server test` | HTTP/WS integration |
| llm runner | `npm run -w @voicechat/llm-runner typecheck` | `npm run -w @voicechat/llm-runner test` | стрим `/v1/run` — реальный `listen()` + `fetch` |
| agent | `npm run -w @voicechat/agent typecheck` | `npm run -w @voicechat/agent test` | bundle test при протоколе/deps |
| UI | `npm run -w @voicechat/ui typecheck` | `npm run -w @voicechat/ui test` | web build для CSS/bootstrap; `npm run build:storybook` при правке сториз/фикстур |
| web | `npm run -w @voicechat/web typecheck` | package test при наличии | `npm run -w @voicechat/web build` |
| desktop | `npm run typecheck:desktop` | `npm run test:desktop` | electron-vite build; native rebuild |
| agent tray | `npm run typecheck:agent-tray` | `npm run test:agent-tray` | electron-vite build/dist |

Desktop has its own lockfile and is excluded from the root npm workspaces.
Before a gate that selects desktop, run `npm ci --prefix apps/desktop` in a
fresh checkout. Root `npm ci` alone does not install `electron` or
`electron-vite`; missing-module errors in desktop typecheck can therefore be
an environment setup failure. See `apps/desktop/package.json` and the root
workspace list. Desktop tests run their existing Node native-module rebuild. Agent tray and
login-application are also excluded from root workspaces and keep separate
lockfiles (`apps/agent-tray/package-lock.json` and
`apps/login-application/package-lock.json`): use `npm ci --prefix apps/agent-tray`
and `npm ci --prefix apps/login-application` when those consumers are selected.
The corresponding dependency manifests are each app's `package.json`; the root
workspace list in `package.json` intentionally omits all three Electron apps.

`npm run verify` выполняет полный набор. Для локального шага предпочтителен узкий гейт затронутых пакетов, затем полный verify перед релизом/крупным merge.

Каталог приложений относит `apps/web-reader` и `apps/web-recorder` к одному продукту
`web-reader`: `npm run gate:app -- web-reader` проверяет оба workspace, сборку
iframe, контракты core-моста и браузерный набор Reader. Рекордер использует только
UI kit и собственные стили, поэтому правка `packages/ui` больше не включает его
как сборочного потребителя. Реализации Playwright API и Chromium связаны через
`packages/browser-contracts`; внутренние правки одного API не запускают тесты
чужих приложений. Изменение общего контракта либо корневой сборки расширяет гейт.
`gate:all` собирает также `@voicechat/web-recorder` до E2E: старый index/набор
хешированных assets нельзя пересобирать после старта fixture-сервера, который
регистрирует static-маршруты при запуске. Иначе iframe может получить пустой
документ вместо текущей сборки.

Замер отдельных гейтов Web Reader 11 сентября 2026 (Europe/Minsk), SHA
`17dd72ff`, macOS arm64 / Apple M2 / 24 ГБ / Node 22.19.0: последовательные
`npm run gate:app -- web-reader` и `npm run gate:app -- web-reader-ui` завершились
с кодом 0 за **112,86 с** и **22,54 с** соответственно (`/usr/bin/time -p`,
полное wall time с typecheck, сборками и E2E). Первый гейт: 410 тестов API,
85 рекордера, 28 мостов ядра и 209 E2E; второй: 54 теста панели, 4 host-контракта
и 3 E2E артефакта. Всего 793 успешных теста, сумма времени гейтов — 135,40 с.
Это один локальный замер с установленными зависимостями, а не среднее по CI;
первая попытка в песочнице остановилась при запуске Chromium и в эти времена
не входит. Логи успешных прогонов: `.long-runs/20260910221626833-da96e570-546c-488d-8b79-7cfc579be1e5.log`
и `.long-runs/20260910222012411-7af767cc-a7c0-4c41-aa6c-10fb196c19fb.log`.

Изолированный набор тестов не означает изолированную подготовку браузерного
окружения: `scripts/application-gate.mjs` перед E2E backend Reader вызывает
`build:frontends` для всех продуктовых панелей и сборку общего web host.
В этом замере сам E2E-набор Reader занял 67,38 с. Гейт `web-reader-ui` собирает
только свою панель и передаёт `VC_E2E_APPLICATIONS=web-reader-ui` общему тесту
артефактов; его E2E заняли 2,88 с, пересборка shell в этом пути не нужна.

After changing shared Reader action types, a focused full-App proxy test needs
fresh product panels, recorder and web host bundles. `npm run build:frontends`
builds the panels; `npm run -w @voicechat/web-recorder build` and
`npm run -w @voicechat/web build` are separate. An old message validator can ignore
a new action and cause a relay timeout even when direct iframe tests pass. The
application gate performs the required builds; this distinction matters when
running a focused browser test manually before the gate.

### Playwright browser preparation

Browser suites using `e2e/vitest.config.ts` (including `gate:quick`,
`test:browser` and `gate:all`) run `scripts/ensure-playwright-browser.mjs`
as global setup. It checks Playwright 1.62's Chromium headless-shell registry
entry (`chromium_headless_shell-<revision>`), the executable used by default
`chromium.launch()`, rather than the full Chromium executable. If missing,
it runs `npx playwright install chromium` once per setup invocation with the
inherited environment, including `PLAYWRIGHT_BROWSERS_PATH`, then checks again.
An existing shell needs no download. With `VC_PLAYWRIGHT_OFFLINE=1` or
`PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1`, a missing shell fails immediately without
spawning an installer. Install failures include the captured output tail.
Injected unit tests run in `test:tooling` without downloading or launching browsers.

### Fast-stage затронутых тестов

Для проверок, которые могут идти дольше 300 секунд, штатный запуск — `npm run gate:fast:logged`. Команда немедленно печатает JSON с `runId`, PID worker-а и абсолютными путями `.long-runs/<runId>.log` и `.long-runs/<runId>.json`; закрытие или таймаут shell-клиента после этого не останавливает worker. Полный объединённый stdout/stderr остаётся в log-файле. Состояние читается отдельной командой `npm run gate:status -- <runId>`: она не перезапускает гейт и классифицирует ран как `running`, `succeeded` (`exitCode: 0`), `failed` (настоящий ненулевой `exitCode`) либо `lost` (running-запись есть, worker уже отсутствует). Повторный status безопасен и только читает артефакты. Универсальный вариант: `node scripts/long-run.mjs start -- <command> [args...]`; argv передаётся напрямую без shell-интерпретации. Реальный прогон 4 сентября 2026 подтверждён для run `20260904125743481-975afbcd-bffa-428f-a2ee-de565fc2c961`: после отдельного 300-секундного таймаута ожидания status оставался `running`, журнал продолжил расти, а итоговая повторная проверка вернула `succeeded` и `exitCode: 0`; полный гейт занял 10 минут 9 секунд. Оба файла в `.long-runs/` подтверждены через `git check-ignore`.

The persisted status JSON uses `running` or `finished`; `succeeded` and `failed`
are classifications returned by the status command. Automation reading the raw
file must check `state: finished` together with `exitCode`, or use the status CLI.
Treating raw `finished` as a failed run can prevent a successful gate from starting
its next step. `scripts/long-run.mjs` defines and validates this distinction.

`scripts/affected-check.mjs` запускает быстрый этап напрямую как `npx vitest related`, чтобы не передавать несовместимый `--related` подкоманде `vitest run`. При параллельных пакетных jobs ограничение worker должно задавать одновременно `--minWorkers` и `--maxWorkers` одним значением. Если передать только `--maxWorkers=1`, Vitest 2 может вычислить минимум выше максимума и завершиться ещё до запуска suites, поэтому структурированного JSON с ошибками тестов не будет; аргументы централизованы в `relatedArgs` и покрыты `scripts/affected-check.test.mjs`.

Размер пула считает `workersPerJob(jobs)` — `availableParallelism() / jobs`, минимум один воркер. Раньше при `--jobs 2` жёстко ставилось `--maxWorkers=1`, и это был самый дорогой параметр гейта: замер на 8 CPU дал `packages/ui` 108 с против 42 с при дефолтном пуле. Крутить пул выше числа CPU бессмысленно — там же: 4 воркера 40 с, 8 воркеров 41 с, 12 воркеров 61 с, `--pool=threads` 44 с, `--no-isolate` 127 с и красный прогон. Машина насыщается уже на дефолте, поэтому ускорение даёт только сокращение объёма работы, а не настройки раннера; единый корневой `vitest.workspace.ts` по этой же причине не заводили.

Граф пакетов в `affected-check` явный (`PACKAGES[].dependsOn`), потому что часть связей живёт только в алиасах: `apps/web` тянет `@voicechat/ui` через tsconfig `paths` и alias в `vite.config.ts`, а в его `dependencies` этого пакета нет. Два сторожевых теста не дают графу разойтись с репозиторием — один требует, чтобы в `PACKAGES` был каждый воркспейс, другой сверяет `dependsOn` с манифестами. Это закрывает дефект, из-за которого десять воркспейсов (`ui-kit`, `app-shell`, `chat-app`, `profile-app`, `projects-app`, `operations-app`, `admin-app`, `stt-runner`, `browser-runner`, `automation-runner`) отсутствовали в списке: их путь не распознавался, и любая правка фронта молча уходила в полный гейт с формулировкой «нераспознанный критичный путь». Пути `e2e/`, `frontend-quality/` и `.claude/` полный гейт больше не включают — у них свои команды.

`application-gate.mjs` also uses this graph for shared host code. Every invocation
now calls `validatePackageDependencies` and `validateApplicationDependencies`
before selecting or running checks,
including explicit application gates and `--dry-run`. The validator compares
workspace dependencies, dev dependencies, peer dependencies, and optional
dependencies with `PACKAGES[].dependsOn` and the catalog's `buildDependencies`;
additional alias edges remain valid. Catalog validation also checks workspace
ownership against the lock file and manifests.
This is a manifest check, so internal application changes still run only their
selected test suites. A package dependency change must update this graph as well
as the application catalog. Release `0.1.296` exposed the missing
`make-app -> make-contracts` and `make-ui -> make-contracts` edges introduced by
localization: the previous
application gate passed package tests, while only the later root regression
checked graph consistency. The release assertion and the application entry point
now share the same validators; regression tests cover both missing edges and
selection of Make UI and its hosts after contract changes.

`apps/desktop` и `apps/agent-tray` помечены `manualGate`: замыкание потребителей их не втягивает, потому что корневой `npm install` их `node_modules` не ставит и чужая правка UI валила бы гейт на машине без локального install.

`apps/browser-runner` has its own `vitest.config.ts`: the source include is
bounded to test/spec files, hooks have 60 seconds, individual tests have 15
seconds, and at most four files run concurrently. Every browser-heavy file owns
real Chromium processes. With the default eight workers, an all-application gate
produced 17 unrelated timeouts; four workers left one completed download stress
case failing only because its 6.37-second duration exceeded Vitest's default five
seconds. The 15-second deadline still catches a stalled action while allowing the
same tests to run under the gate's CPU and browser-process load. Tests import
`describe`/`it`/`expect` explicitly, so `globals` remains disabled.

Expiry tests must keep the live control token well beyond fixture setup and RPC
latency, then create a separate already-expired token for the negative case. The
Make task-scope MCP test uses a ten-second live token and a deliberately expired
100-millisecond token. A 100-millisecond live token intermittently expired between
`initialize`, `tools/list`, and the mutation assertion during an all-app gate.

The Browser Runner prompt/evaluate lifecycle test gives Chromium one second to
open the JavaScript dialog, then deliberately waits 1.2 seconds before answering.
This still proves that dialog waiting pauses the evaluate budget without letting
gate scheduling consume the former 100-millisecond setup allowance first.

Native audit fixtures reuse one public URL. Chromium may restore the prior
document's scroll offset when that URL is reloaded, including after an offscreen
`content-visibility:auto` case. The fixture loader sets manual scroll restoration
and returns to the viewport origin after each navigation so visibility and pointer
comparisons start from the viewport declared by the fixture.

Прогон витрины через axe разбит на три шарда `packages/ui/src/test/stories.a11y.{0,1,2}.dom.test.tsx` поверх общего `storiesA11yShard.tsx`. Vitest параллелит по файлам, а не по тестам, и один файл на 457 проверок ложился в конец прогона: `packages/ui` целиком 72 с, без этого файла 53 с, сам файл 24 с — то есть его время почти не перекрывалось с остальными 148 файлами. После шардирования те же проверки идут 14,5 с.

Глоб в шардах **ленивый** (без `eager: true`) и покрывает всю витрину; свою треть шард отбирает по остатку от деления пути. Так сохраняется свойство прежнего файла — новая сториз попадает под проверку сама, без правки списка, — но каждый шард импортирует лишь треть модулей.

Заодно закрыт пробел: `.storybook/main.ts` собирает сториз из одиннадцати пакетов, а a11y-прогон глобил только `packages/ui/src/components`. Сториз девяти пакетов-приложений (`app-shell`, `chat-app`, `web-reader-app`, `playwright-reader-app`, `projects-app`, `operations-app`, `admin-app`, `sessions-app`, `profile-app`) через axe не проходили вообще — теперь проходят, это +59 сториз, 456 → 515. Нарушений при подключении не обнаружилось. Список пакетов в глобе задан явно (маска по всем каталогам затянула бы `src/stories/foundations`, исключённые осознанно), и его расхождение с `.storybook/main.ts` ловит отдельный тест в шарде 0.

DOM-тесты, ожидающие перерисовку после смены `window.location.hash`, задают таймаут явно: `packages/ui/src/App.projects.dom.test.tsx` держит хелпер `findProjectPage()` с запасом 10 с, как `renderApp()` в `App.dom.test.tsx`. Дефолтной секунды `findBy*` под параллельным прогоном не хватает — тест краснел в полном гейте и проходил в одиночном. Обратное тоже верно: снижать эти запасы ради скорости не стоит, на зелёном прогоне ожидание завершается сразу и ничего не стоит.

### jsdom только тем, кому он нужен

`packages/ui` ставит `environment: 'node'` по умолчанию и выдаёт jsdom по глобу `src/**/*.dom.test.{ts,tsx}`. Конвенция имён в пакете разделяла эти два вида тестов давно, конфиг ей просто не следовал и давал jsdom всем 154 файлам. Метрики прогона показывали 88 с на создание окружения и 33 с на setup из ~364 с всей работы.

Десяти файлам jsdom нужен вопреки имени (стор пишет предпочтения в `localStorage`, хук слушает события документа, `dnd` считает геометрию pointer-событий) — у каждого в шапке стоит `// @vitest-environment jsdom` с причиной, а не общий список в конфиге.

Выигрыш **скромный: 4–5%** (чередующийся A/B: 55,7→54,9, 58,1→55,1, 59,2→55,1 с). Создание окружения подешевело с 88 до 65 с, но `packages/ui` упирается не в него. Побочный и, возможно, более полезный эффект — разброс: node-версия дала 54,9/55,1/55,1 против 55,7/58,1/59,2 у jsdom-всем.

`setupFiles` при этом не пришлось трогать: `src/test/setup.ts` весь под охраной `typeof window !== 'undefined'` и переживает node-окружение как есть.

### Чистый профиль тестов (31 августа 2026, load ~2,5)

Единственный замер, снятый при свободной машине, — остальные плавают в разы из-за прогонов соседних worktree. Гейт: typecheck 14,4 с (тёплый инкрементальный кеш), тесты 116 с, web-сборка 20,4 с, витрина 45,4 с — итого ~196 с.

Раскладка тестов по пакетам: `packages/ui` 70,5 с и `apps/server` 59,8 с дают **90% всего времени**, остальные двадцать пакетов — 4,7 с и меньше каждый. Оптимизировать что-либо, кроме этих двух, бессмысленно.

| пакет | wall | сумма работы по файлам | параллелизм | самый медленный файл |
|---|---|---|---|---|
| `packages/ui` | 70,5 с | 184 с (154 файла) | 2,6× | 23,1 с = 12,6% суммы |
| `apps/server` | 59,8 с | 364 с (136 файлов) | 6,1× | 33,2 с = 9,1% суммы |

Два вывода. Первый: **разрезка файлов исчерпана** — доминирующего файла не осталось ни там, ни там (было 39 с у `rest.test.ts` и 24 с у прогона витрины). Второй: `apps/server` уже почти упирается в 8 ядер, а `packages/ui` разгоняется только в 2,6× — но это **не размер пула**, см. ниже.

**Размер пула воркеров трогать не нужно — проверено трижды, последний раз чередующимся A/B.** `packages/ui`: дефолт 69,5 с против 81,7 с при `minWorkers=maxWorkers=8`, и 85,9 с против 99,2 с во второй паре — дефолт быстрее в обеих. Одиночная серия до этого показывала обратное (дефолт 117 с против 86 с при восьми), но это был скачок нагрузки ровно на дефолтном прогоне: **серию без чередования на этой машине читать нельзя**. Низкий параллелизм `ui` объясняется не пулом, а тем, что jsdom-setup платится в каждом файле заново и длительности файлов разбросаны — хвост определяет wall.

Витрина за август подорожала с 30 с до 45,4 с и занимает почти четверть гейта. Это следствие роста числа сториз, а не регрессии сборки; если гейт снова станет узким местом, смотреть надо туда, а не в тесты.

### Переходы статусов ранов охраняются в SQL и потому молчат

Методы жизненного цикла ранов (`appendComponentQaLog`, `cancelComponentQaRun`,
`linkIntegrationTestFixRun` и подобные) держат охрану прямо в запросе:
`... WHERE id=? AND status='running'` или `... AND linked_fix_run_id IS NULL`.
Вызов на ране в другом статусе **ничего не делает и ошибки не даёт** — `changes`
просто равен нулю.

Из-за этого регрессия здесь не падает, а проявляется поведением: «лог иногда не
пишется», «отменённый ран продолжает копить вывод», «ссылка на исправление
перескочила на второй fix-ран». Тест на такой метод обязан проверять не только
успешный путь, но и вызов из неподходящего статуса — иначе снятие охраны
проходит незамеченным (проверено: пять таких мутаций набор до этого не ловил).

Отдельная деталь про доступ: `cancelComponentQaRun` для чужого пользователя
падает как **«ран не найден»**, а не «нет прав», потому что `getComponentQaRun`
сначала не находит ран в чужом проекте. Это правильнее: «нет прав» подтвердило бы
существование рана. Тест закрепляет именно эту формулировку.

### Невызванная функция — это либо непокрытая, либо мёртвая. Разделять обязательно

Срез по невызванным функциям (ниже) даёт смешанный список: часть методов не
вызвана **тестами**, часть — не вызвана **вообще ничем**. Писать тесты на вторые
хуже, чем ничего: тест закрепит код, который надо удалить.

Разделяет простой подсчёт ссылок по репозиторию (исключая `node_modules` и
генерируемый `generated/kb/documents.json` — там встроены тексты статей, и они
дают ложные совпадения):

```bash
grep -rn "\bимяФункции\b" --include='*.ts' --include='*.tsx' . | grep -v node_modules | grep -v generated/kb
```
Одно совпадение — только объявление, функция мёртвая.

Из 25 невызванных функций `db/database.ts` на 1 сентября 2026 мёртвыми оказались
пять: `taskChatLlmDefaults`, `recommendedProjectAssignments`, `setCiWorkspaceSize`,
`releaseDoneWorkspaces`, `isCommitStepLike` (у последней комментарий описывал
намерение — «актуализация БЗ встаёт перед шагом коммита», — которого в коде уже
нет). Удалены.

**Почему их не поймал typecheck: в `apps/server` были выключены `noUnusedLocals` и
`noUnusedParameters`.** Флаги включены, 42 ошибки разобраны — среди них нашлась
ещё одна мёртвая функция, `runKbUpdateStep` в `ci/runManager.ts` (48 строк):
встроенный CI-шаг «Актуализировать базу знаний» переехал в `merge/runManager.ts`,
а реализация в CI-ране осталась. Теперь такой код ловится на компиляции, и
ручной поиск по счётчику вызовов нужен только для методов, которые вызывает
продукт, но не вызывают тесты.

### Где в большом файле искать непокрытое: счётчик вызовов функций

Процент по файлу на 9643 строки ничего не подсказывает — 787 непокрытых ветвей
`db/database.ts` размазаны по 609 функциям. Полезнее другой срез из того же
отчёта: **какие функции не вызывались ни разу**.

```bash
cd apps/server && npx vitest run --silent --coverage --coverage.reporter=json \
  --coverage.include='src/db/database.ts' --coverage.thresholds.branches=0
# затем по coverage/coverage-final.json: fnMap + f, где f[id] === 0
```

На 1 сентября 2026 таких нашлось **45 из 609**: группа отложенной уборки
managed-разговоров, журнал тревог машины, привязка workspace разговора,
`setUserRole`, `pruneEmailVerifications`, часть методов Component QA и
Integration QA. Это не «мало покрытые», а «не вызванные ни одним тестом» — и
проверка мутацией это подтвердила: из пяти мутаций в этих методах существующий
набор не поймал **ни одной** (для сравнения, на `users/auth.ts` из пяти уже
ловились три).

Отсюда правило поиска цели: в большом файле сначала смотреть список невызванных
функций, а не общий процент.

### Добавляет ли новый тест что-нибудь: проверять мутацией **без** него

Процент покрытия на этот вопрос не отвечает. Файл может показывать 98% строк за
счёт интеграционных тестов, и юнит-тест поверх них не добавит ничего, кроме
времени прогона. Правильная проверка — сломать инвариант и прогнать набор
**без нового файла**: поймал — тест избыточен, не поймал — защищает реальную
регрессию.

На `users/auth.ts` (98,34% строк за счёт route-тестов) из пяти мутаций три уже
ловились существующим набором:

* префикс `__Secure-` перестал добавляться по https — ловится;
* `x-forwarded-proto` перестал читаться — ловится;
* сессионная cookie без `HttpOnly` — ловится;
* **`SameSite=Lax` → `Strict` у cookie устройства — НЕ ловится**;
* **выход перестал гасить старую пару имён — НЕ ловится**.

То есть новый файл `auth.cookies.test.ts` оправдан двумя случаями из пяти, и
честно говорить именно так, а не «покрыл auth.ts». Первый случай — доверие
устройства ломалось бы при заходе по ссылке из письма, второй — половина
признаков сессии переживала бы logout.

### Мутационная проверка находит то, чего не видит процент покрытия

Приём: временно ломается инвариант в коде, прогоняются тесты, исходник
восстанавливается. Если прогон остался зелёным — тест декоративный. За два цикла
это дало 16 проверок и один настоящий пробел.

Пробел был такой. В `packages/operations-app` тест «после dispose состояние
заморожено» проходил и **со снятой** охраной `disposed` в `store/core.ts`:
до `setState` дело не доходит, потому что раньше срабатывает охрана контроллера
(`current(token)` возвращает false у disposed-контроллера). То есть охрана в ядре
— вторая линия обороны, и проверить её можно только прямым тестом самого ядра,
что и сделано в `store/core.test.ts`. Покрытие при этом показывало 100% строк —
строка выполнялась, просто её эффект был не наблюдаем.

Мутации гоняются **скриптом-файлом с аргументами**, а не инлайновым `python3 -c`:
кавычки внутри мутируемой строки ломают инлайн-вариант, он молча не применяет
мутацию и печатает зелёный прогон — со стороны неотличимо от «тест не ловит».

### Ветви `apps/server`: где они сосредоточены

Замер 1 сентября 2026: **3607 непокрытых ветвей**. Распределение сильно
неравномерное — десять файлов держат больше половины:

| файл | не покрыто ветвей | % |
|---|---|---|
| `db/database.ts` | 787 | 79% |
| `ci/runManager.ts` | 209 | 73% |
| `server.ts` | 183 | 65% |
| `routes/rest.ts` | 152 | 72% |
| `users/auth.ts` | 119 | 78% |
| `routes/projects.ts` | 114 | 67% |
| `make/workspace.ts` | 109 | 84% |
| `preview/manager.ts` | 107 | 64% |
| `turns.ts` | 99 | 79% |
| `routes/make.ts` | 98 | 50% |

По абсолютному числу браться стоит за `db/database.ts`, по проценту — за
`routes/make.ts` (50%) и `preview/manager.ts` (64%). Это в основном необработанные
ветки ошибок: маршруты и оркестраторы проверены на успешном пути, а на отказах
зависимостей — нет.

### Покрытие: `npm run test:coverage`

Провайдер — `@vitest/coverage-v8` (2.1.9, в корневых devDependencies). Гоняются три пакета, где живёт 76% тестов; пороги заданы в их `vitest.config.ts` и валят прогон по коду возврата. База на 31 августа 2026:

| Пакет | строки | ветви | функции |
|---|---|---|---|
| `packages/shared` | 86,29% | 84,08% | 67,23% |
| `apps/server` | 85,39% | 74,84% | 84,80% |
| `packages/ui` | 85,01% | 82,41% | 58,60% |

Пороги — **«трещотка»**: поставлены чуть ниже факта, чтобы покрытие нельзя было уронить, а не чтобы дотянуться до цифры. Опускать их можно только вместе с объяснением почему.

Две ловушки подсчёта, обе проверены на этих замерах:

* **`coverage.include` обязателен.** Без него v8 считает весь граф зависимостей: `packages/ui` показал 181 960 «строк пакета» и 17,5% покрытия — это артефакт подсчёта, а не состояние кода. С `include: ['src/**/*.{ts,tsx}']` — 30 540 строк и 85,01%.
* **Низкий процент функций в React-пакетах не означает непроверенный код.** v8 считает каждый обработчик и колбэк отдельной функцией, и в `packages/ui` их кратно больше, чем осмысленных точек входа. Смотреть надо на строки и ветви.

**`--root <пакет>` не заменяет запуск из каталога пакета:** он меняет корень Vitest, но не `cwd`. Тесты, читающие файлы относительно рабочего каталога (`packages/ui/src/architecture.test.ts`, `src/store/preferenceKeys.test.ts` — оба сканируют `src` через `readdirSync`), падают с `ENOENT: scandir '<репозиторий>/src'`. Для замеров и покрытия зовите `npm run -w <пакет> test -- --coverage`; `--root` годится только когда в выборке нет cwd-зависимых тестов.

### Development gate: `npm run gate:fast`

#### Universal search browser synchronization

The viewport matrix starts a fresh document before each case. Same-hash
navigation retains transient mobile drawer state, including the open drawer
needed to restore the palette opener on Escape. Keep authenticated storage, but
isolate this transient state rather than weakening focus or pointer checks.

Universal search browser synchronization is implemented in
`e2e/universalSearch.e2e.test.ts`. Its observer is registered before opening
and typing, captures a new main-frame POST request to the current stand's exact
`/api/universal-search` URL with the requested query, and accepts only that
request's completed response. API fixture calls, previous in-flight requests,
other queries, methods and origins cannot satisfy it. HTTP errors, unavailable
groups, missing expected IDs/deep links and request cancellation have distinct
failures. Before changing the query, the helper proves that the real palette
dialog and its combobox are visible and that the combobox is editable. It then
handles a repeated query by completing a distinct reset-query request before
arming the requested query. Clearing and immediately refilling the input is not
sufficient: React can batch both updates into the unchanged state, and a
previously scheduled same-query debounce can otherwise satisfy a newly attached
observer. The regression test records the deterministic reset-query →
requested-query order. The helper then waits for each requested source/title
option to become visible. Search
observation and option waits retain bounded 10-second limits;
there is no readiness sleep. The delayed-response fixture also uses
`SEARCH_TIMEOUT` for its interception wait; Vitest's default one-second
`vi.waitFor` deadline can expire while the fresh page opens the palette on a
loaded machine, before the observed request is sent.

The palette opener is not a readiness signal. Core UI can render `.cmdk-open`
before the global `Control+k` listener is committed, so a single early shortcut
is lost and no search request follows. A sidebar collapsed by Make (the files
case) stays collapsed after navigation and leaves the opener outside the
viewport, so clicking it is not reliable either. `open()` therefore repeats
`Control+k` until the dialog is visible, and the navigation cases start from
`about:blank` instead of a hash-only `goto` that keeps the previous document.

The published Core UI 1.5.18 palette uses a 200 ms debounce for nonempty queries,
resets its query on reopening and does not retrigger its search effect for an
unchanged mounted input. The E2E verifies this behavior in Chromium. Calling
the helper again with the same mounted value completes the reset-query barrier
before arming a fresh search. A controlled delayed-response case demonstrates why
counting arbitrary options is insufficient: local command options for
`Настройки` already exist while the search response is withheld. Another case
keeps the expected option hidden after a successful real response and verifies
that readiness waits for visibility. Negative cases cover old and unrelated
responses, a response before the triggering action completes, HTTP 400/503,
unavailable sources, missing hits and aborted requests.

HTTP 400/503, unavailable-source and empty-result diagnostics use a controlled
main-frame browser fetch after registering the route and response observer.
They assert the intercepted request identity and status, then call
`checkSearchResponse()`, the same validator used by `open()` before option
visibility checks. This removes cold palette opening and client debounce from
the diagnostic observation deadline; the 10-second search limit is unchanged.
`VC_SEARCH_DIAGNOSTIC_STRESS=1` repeats each of these four cases 20 times
(Vitest repeats, not retries) while ordinary runs retain 18 cases. Run it with
the seven-file parallel browser batch and `VC_E2E_WORKERS=2` to exercise load.
The observer-identity fixture's route-count waits also use `SEARCH_TIMEOUT`
instead of Vitest's default one-second deadline. Its cleanup releases the
action barrier and settles the observation so a failed route assertion cannot
leak an unhandled rejection into later cases.

Navigation remains six separate `it.each(SEARCH_SOURCES)` cases, each checking
the deep link after reload, plus the kanban-message context case. Existing
authentication and secret exclusion checks remain in the same suite; the
palette UI case covers touch opening, focus trap and focus restoration at one
desktop viewport in the light theme (multi-theme/viewport geometry belongs to
Core UI). `[palette:timing]` logs opening, fill, request,
completed response and visible-option elapsed times; `[palette:navigation]`
records each source through reload.

The former opt-in `VC_SEARCH_ACCEPTANCE` mode (twenty repeated runs and a nested
quick gate) was removed in wave 2 of test reduction; repeat the file with Vitest
manually when stability evidence is needed. The
parallel allowlist includes sessions, projects,
gitPane, universalSearch, both Web Reader suites and toolIntegration; other
integration suites remain serial. The normal `browser.json` is overwritten,
so its single latest result is insufficient evidence of twenty runs.

#### Universal search browser-gate diagnostics

On 2026-10-16, three consecutive complete integration runs on MacBook passed
with two workers in the parallel batch and all 18 universalSearch cases passing
without retries or skips. In 51 ordinary searches across these runs, opening took
10–130 ms, fill-to-request 201–336 ms, request-to-completed-response 39–75 ms,
and response-to-visible-option 3–34 ms. Total search readiness was 289–498 ms;
the 18 source navigations through reload took 419–1,659 ms. These observations
identify client debounce/scheduling as the largest search-wait component on this
stand, and demonstrate why response and DOM readiness are separate conditions.
The historical October 6 timeout was not reproduced; the measurements do not
establish a cold-FTS or port-conflict explanation. Per-run evidence is preserved
in `docs/test-evidence/universal-search/`; the source SHA-256 is recorded in
each exit report.

Task acceptance uses `npm run gate:quick -- --base <sha>`. It reuses
`application-gate.mjs` ownership, diff (including untracked files), and contract
planning. Selected local workspaces run typecheck and build when present,
changed test files run explicitly, and changed source files are passed to
`vitest related --run` from their workspace directory. Declared consumer
contract suites remain selected even when the consumer is also an application.
Known tooling changes select changed node:test files, transitive static
import consumers and the sibling `<name>.test.mjs` of a changed `scripts/<name>.mjs`
(scripts tested as child processes are not imported by their tests). A root
`package.json` whose diff touches only `scripts` is proven by `ownerPinChanges`
(`rootScripts`) and selects the tests of repository scripts that the changed
commands newly reference (`rootScriptPaths`), not `gate:all`; package.json files
under `apps/` or `packages/`, other root fields and archive replacements keep their
previous handling. Unknown paths, gate/build/deploy scripts and configuration or
manifest/lock changes retain `npm run gate:all`. `--dry-run` prints the plan
and commands without running checks.

Before 2026-10-26 a worker that added one npm script got `gate:all` (about 8 minutes)
and looped six times on failures in suites unrelated to its diff. Failures outside
the diff are handled by the rule in the root `AGENTS.md` (rerun those files, compare
with `origin/dev`, report instead of rerunning the gate).

`npm run test:files -- <repository-relative-test> ...` validates ownership and
groups files into workspace Vitest, root node:test, or retained E2E Vitest
runners. Both entrypoints stop at the first failing runner and print
`GATE-FAILED-TESTS: <json>` with failed repository-relative test files.
Vitest JSON results and node:test failure events provide the paths; infrastructure,
typecheck/build, or full-fallback failures without a test report produce an empty
array, requiring the whole gate to be retried. Reports use unique temporary
directories under `artifacts/gate-quick` and are removed after each runner.
Full repository and release gates remain supervisor responsibilities.

The current command is `node --import tsx scripts/application-gate.mjs --worktree`.
It selects complete application typecheck/test suites from the diff against HEAD,
including untracked files. `gate` uses the branch diff against origin/main.
Public contracts select consumer bridges; unknown root/configuration changes
select the full fallback described under the frontend gate below. External owner
applications have no local internal suite; an explicit request identifies their
repository. `--dry-run` prints selections and reasons without executing checks.

Known browser test paths come from the catalog plus the route-budget suite; an
E2E-only diff selects the complete named suite without unrelated server units.
Browser configuration selects every browser suite. Budget changes retain real
Web/Desktop measurement. An explicit allowlist of long-run, artifact-verifier and
route-budget/compression tooling runs the entire root tooling regression suite;
production build/deploy/gate scripts and unknown files still select the full
fallback. Mixed diffs retain the complete affected application suites. Contract
checks for the same consumer combine their file lists and typecheck once.

`npm run gate:audit` writes the plans and exact commands for 20 representative
diffs to `artifacts/gate-timings/audit.json`. `-- --run <id>` executes one through
the same command planner as a real gate and records actual elapsed times. It is
an explicit benchmark, not a replacement for the real-diff gate. Normal runs
record `changed.json`, full stages record `full.json`, and browser batches record
`browser.json`. Reports include failures and must not be treated as successful
when the command exited nonzero. No previous test result is reused to skip tests. The selection audit reduced full fallbacks from 12 to 4 of 20 scenarios. Measured scoped checks took 8.08 seconds for a Projects E2E edit and 10.62 seconds for the artifact verifier; the full development gate passed in 341 seconds, including 135.25 seconds for retained browser integration. The mandatory branch gate repeated successfully in 350 seconds with 134.73 seconds of browser integration. Detailed evidence and the unchanged UI-owner selection review are in `docs/plans/test-gate-scope.md`.

The legacy `gate:fast` and `gate` commands retain complete suites;
`gate:quick` is the separate related-test task gate. The older
`affected-check.mjs --fast` implementation and its historical 28-second UI
measurement describe the predecessor, not current gate:fast behavior. The public
`affected-check` npm alias now invokes the application planner too.

## Стратегия тестов

A fresh authenticated Core browser profile can show two consecutive first-run
dialogs: `OnboardingModal` after settings load, then `ShellTour` after onboarding
completion. Production image-viewer QA must wait for and dismiss these dialogs
before clicking the gallery. An immediate visibility check can race settings
loading; file-input assignment can succeed underneath an overlay while an actual
viewer click remains blocked. The standalone Image Studio UI has neither Core
onboarding dialog.

`apps/server/src/server.test.ts` задаёт временный `VC_DATA_DIR` для HTTP/WS и
web-статики с очисткой после закрытия приложения. Без этого `loadConfig({ PORT: '0' })`
открывал домашнюю БД пользователя: гейт зависел от её схемы `model_prices` и мог
записывать в пользовательские данные. Интеграции нового Playwright Reader используют
свою временную директорию и БД `:memory:`.

The speech recovery suite in `apps/server/src/server.test.ts` creates an in-memory
database, reads the admin's Whisper model once and waits for Fastify readiness
in `beforeAll`. This keeps startup time out of the recovery test. Three authenticated
requests to the same server cover an outage, recovery and a missing STT model.
The last response must still report TTS as available. `afterAll` closes the server
and database. On m2, nine runs executed in three parallel groups passed under the
five-second limit; the timed recovery scenario itself took 24–73 ms.

Playwright Reader's panel observes dialog metadata independently of MCP commands.
In `sislex/playwrightreader:system-tests/playwrightReader.e2e.test.ts`, wait until the model-answered prompt leaves
the panel and the next alert's exact message is visible before clicking OK.
Otherwise the test can answer a stale prompt, leave the real alert open, and
cascade into unrelated download/login/Make-preview failures. The complete
29-scenario browser suite validates this synchronization.

The Make browser fixture now reserves an OS-selected port and starts the local
Node/tsx process directly, retains bounded startup output, detects early process
exit, and waits for shutdown before removing temporary data. This avoids opaque
`npx` startup failures and abandoning its server child. Image Studio's selection
fixture scrolls the canvas back into view after checking footer controls; pointer
coordinates from an offscreen canvas cannot exercise selection.

В песочнице macOS настоящий Chromium может падать на MachPortRendezvous, а тесты
остановки процессов — на запрете просмотра дерева процессов. Такой гейт нужно
повторить с разрешением вне песочницы; это ограничение среды, не повод отключать тест.

Shared — чистые unit и contract tests без моков. Здесь проверяются union/runtime lists, parsers, policy, state machine, prompt и преобразования.

**У разрезки файла есть порог, ниже которого она не окупается.** Разрезка `rest.test.ts` (138 тестов → 5 файлов) дала 26 → 15 с. Та же операция над `rest.auth.test.ts` (49 тестов → 3 файла по темам «вход/2FA», «сессии», «устройства») не дала ничего: чередующийся A/B на пакете — 146,9/146,8 с одним файлом против 146,5/157,5 с тремя. Причина в том, что каждый файл серверного набора платит полную стоимость сборки своего графа модулей и `collect`, и при ~16 тестах на файл эта плата съедает выигрыш от параллелизма. Разрезка откачена: три файла вместо одного при нулевой выгоде — только лишняя площадь для конфликтов при мерже параллельных ветвей.

Отсюда правило: прежде чем резать файл, проверьте A/B на пакете, а не только «файл в одиночку». Признак, что резать стоит: время файла почти не перекрывается с остальным пакетом (сумма «без файла» + «только файл» ≈ время пакета) **и** тестов в нём заметно больше сотни.

`buildServer()` в тесте всегда получает временный `VC_DATA_DIR`, даже если тест проверяет
только HTTP/WS и не работает с данными явно. Иначе `loadConfig({ PORT: '0' })` открывает
`~/.voicechat-server/voicechat.db` пользователя: состояние другого checkout делает тест
недетерминированным (в `server.test.ts` это проявилось как `model_prices has 10 columns
but 9 values were supplied`). Несколько серверов получают разные подкаталоги, закрываются
до удаления корневого временного каталога; cleanup допускает отказ первоначального запуска.

**Файловая sqlite в тестах `apps/server` — не техдолг, а необходимость.** Из 28 тестов, открывающих БД файлом, 23 закрывают её и открывают тот же файл заново: так проверяются миграции, а с `:memory:` это невозможно в принципе (новая память пуста). Остальные готовят «старую» БД сырым `new Database(file)` и тоже требуют файла. Замена на `:memory:` здесь не оптимизация, а поломка проверок.

**Мерж ветки, отведённой до разрезки, воскрешает `routes/rest.test.ts`.** Git видит «на их стороне файл есть и изменён, на нашей удалён» и возвращает его — вместе со всеми тестами, которые в нём успели дописать. Пакет после этого зелёный не бывает: тесты дублируются, а в воскресшей копии живёт прежний баг с каталогом данных из `Date.now()`. Признак — падение в `src/routes/rest.test.ts`, которого в ветке быть не должно.

Разбор: сравнить названия тестов воскресшего файла и пяти `rest.*.test.ts`, перенести то, что есть только в нём, в файл соответствующего describe (не забыв дописать нужные псевдонимы в преамбулу — `agentRegistry` и подобные объявляются в каждом файле по потребности), затем удалить `rest.test.ts`. Учтите, что воскресшая копия бывает одновременно и новее (дописанные тесты), и старше (в ней может не быть тестов, пришедших в разрезанные файлы позже) — канонична разрезанная версия.

REST-набор разрезан на `rest.auth`, `rest.admin`, `rest.conversations`, `rest.machines`, `rest.files`, а общая обвязка живёт в `apps/server/src/routes/restHarness.ts` (`setupRestHarness()`; имя без `.test.ts`, иначе файл попал бы в `include` как набор без тестов). Причина — Vitest параллелит по файлам, а не по describe: единый `rest.test.ts` на 2503 строки и 138 тестов шёл 23–26 с и был критическим путём всего пакета. После разрезки те же 138 тестов идут 15 с, а пакет целиком — 53–55 с против 71–104 с (замеры A/B в одной сессии). Тела тестов при разрезке не переписывались: каждый файл получает изменяемые поля обвязки в свой `beforeEach` (`({ app, db, token } = harness)`), который регистрируется после хука обвязки, а стабильные (`inj`, `sentMails`, `triggerDeploy`, `SECRET`, `U`) — деструктуризацией.

Server HTTP тестируется `app.inject()` с `:memory:` SQLite. WebSocket поднимает ephemeral listener и реальный ws-клиент, но engines/CLI заменяются fake. Spawn, fetch, filesystem и resource probes инъектируются. Тест никогда не использует настоящий HOME или найденные repo-модели; `VITEST` отключает autodiscovery. Глобальные `testTimeout` и `hookTimeout` server-набора — 60 секунд. Раньше test timeout стоял 10 минут с обоснованием «полный merge-гейт запускает пакеты параллельно и сажает их на один воркер»; обоснование отменилось вместе с `--maxWorkers=1`, а десять минут маскировали зависший `listen`/ws вместо быстрого падения. Многошаговые оркестраторы (CI-, merge- и release-раны) тестируются тем же приёмом: реальный `CommandExecutor` заменяется `vi.fn`, который узнаёт скрипт по подстроке и отдаёт заготовленный stdout, а `now` инъектируется счётчиком, поэтому порядок команд и длительности детерминированы без git, сети и CLI (образец — `merge/runManager.test.ts`, разбор в [features/merge-runner.md](features/merge-runner.md)).

Исполнитель LLM (`apps/llm-runner`) тестируется как сервер — `app.inject()` и фейковый `spawn`, — но поток `/v1/run` проверяется только через реальный `listen()` и построчное чтение `fetch`: `inject()` отдаёт тело целиком и не показал бы, что строки не буферизуются. Тем же `inject()` покрываются профильные файловые API `/v1/auth/status`, `/v1/files/read`, `/v1/fs/cc/*` и `/v1/fs/cx/*`: тесты заводят временный `dataDir`, создают профили `cli-users/<base64url(user)>` и проверяют, что формы ответов совпадают с прежними серверными роутами. Bearer в тестах обязательно ASCII: значение заголовка — ByteString, и `fetch` с кириллическим токеном падает до запроса.

UI store тестируется без React; DOM components — jsdom + Testing Library + fake bridges. Проверяются пользовательские действия и наблюдаемый результат, не внутренние state setters. Таймеры voice/TTS управляются fake clock.

Agent тестирует config/platform/exec/fs/pty/telemetry/shutdown/single-instance отдельно от socket. Connection test проверяет routing/reconnect с fake ws. Платформенные ветки должны покрывать Linux/macOS/Windows/Termux через инъекцию или controlled platform override. Рабочий приём — платформа необязательным параметром функции со значением `process.platform` по умолчанию (`fileOps.ts:toNativePath(path, platform)`): тогда win32-ветка проверяется на POSIX-CI обычным вызовом с `'win32'` и семейством `path.win32`. То, что эмулировать нельзя (реальное чтение файла по MSYS-пути), закрывается `it.runIf(process.platform === 'win32')` и на Linux просто пропускается.

Electron main/preload код тестируется без запуска реального окна, где возможно. Native SQLite перед тестом пересобирается под Node ABI, перед Electron build — обратно под Electron ABI.

**Временный каталог теста заводится `mkdtempSync`, а не именем со временем.** В
`routes/rest.test.ts` каталог данных строился как
`vc-rest-test-${Date.now()}-${id}`, где `id` в этот момент всегда 0: два теста,
попавшие в одну миллисекунду, работали в одном `VC_DATA_DIR`. Make-тест видел
индекс публикаций соседа и падал на «Публикация не найдена или снята» примерно
раз в несколько полных прогонов — изолированно и при запуске одного файла тест
всегда проходил, поэтому флейк выглядел «случайным падением гейта». Правило:
уникальность каталога даёт файловая система (`mkdtempSync`), а `afterEach` его
удаляет — иначе каталоги копятся в `tmpdir` каждым прогоном.

**`findBy*` must allow for a cold lazy chunk.** Testing Library defaults to a
one-second async timeout, while many application screens use `Suspense` and
dynamic imports. Full package runs and release regression execute other suites
in parallel, so the first lazy import can be much slower than an isolated test.
`App.projects.dom.test.tsx` previously timed out on the project settings chunk;
release `0.1.299` later timed out on the first TaskModal chunk after five seconds,
although the whole `App.dom.test.tsx` file passed in isolation. The shared setup
in `packages/ui-foundation/src/test/setup.ts` therefore configures
`asyncUtilTimeout: 10_000`. This only bounds asynchronous loading: successful
queries still return immediately, while the package-level 60-second test timeout
remains the outer guard for hangs. Do not add per-query `findBy` timeouts for
ordinary lazy screens. Multi-render queue assertions may keep an explicit
10-second `waitFor` to document that dependency. The characteristic signal is a
release-gate failure that passes both as a focused test and as its complete file.

**Код возврата гейта читается у самого гейта, а не у последней команды строки.**
`npm run gate > log 2>&1; echo "RC=$?"; grep …` — здесь фоновая задача сообщает
код `grep`, и красный гейт выглядит зелёным. Это та же ловушка, что описана в
корневом `AGENTS.md` про `| grep error; echo ok`, только в форме «и потом
посмотрим лог». Проверять надо `$?` сразу после `npm run gate` и ничего после
него в той же строке не запускать.

## Таймаут тестов сервера рассчитан на загруженную машину

`apps/server/vitest.config.ts` держит `testTimeout: 60_000` не потому, что тесты
медленные: самый долгий тест пакета идёт **5 секунд** на свободной машине, а весь
набор (1781 тест) — полторы минуты. Запас нужен на конкуренцию прогонов.

Тот же конфиг задаёт `hookTimeout: 60_000`. Vitest ограничивает `beforeEach`,
`afterEach`, `beforeAll` и `afterAll` отдельным дефолтом в 10 секунд, поэтому
одного увеличенного `testTimeout` недостаточно: под высокой CPU-нагрузкой
инициализация Fastify/SQLite не успевала завершиться, и один release gate ронял
11 несвязанных тестов в четырёх файлах сообщением `Hook timed out in 10000ms`.
Этот лимит остаётся конечным и равен лимиту теста, поэтому зависший cleanup или
server startup по-прежнему обнаруживается за минуту.

Регрессия ходит в собственном worktree одновременно с другими прогонами на тех
же восьми ядрах, и vitest каждого из них берёт примерно по воркеру на ядро.
Замеренная деградация в такой ситуации — **7–8 раз**: `collect` 91 с → 621 с,
`transform` 12 с → 95 с. Пятисекундный тест превращается в сорокасекундный, и
при прежнем лимите 30 с падали четыре теста в `rest.auth.test.ts` и
`rest.conversations.test.ts`, которые локально идут по две секунды.

Отличить этот случай от настоящей регрессии просто — по трём признакам в логе:

- `collect` сопоставим с общей длительностью прогона (норма — десятые доли);
- `Timeout calling "onTaskUpdate"` — воркер не достучался до основного процесса
  по RPC, к коду это отношения не имеет;
- падают разные, ничем не связанные тесты, а поодиночке файлы зелёные.

Возвращать прежние десять минут не нужно: длинный лимит маскирует зависший
`listen`/ws вместо быстрого падения. Если прогонов на машине много, правильнее
ограничивать их параллелизм снаружи, а не растить лимит.

**Закрывать WebSocket в тесте — только `terminate()`.** `close()` по сокету,
который ещё не установил соединение (а на загруженной машине он не успевает),
бросает «WebSocket was closed before the connection was established», и vitest
засчитывает это как ошибку всего прогона со словами «This might cause false
positive tests». `terminate()` безопасен в любом состоянии; рядом полезен пустой
обработчик `error` — он гасит гонку «сервер разорвал соединение уже после того,
как тест принял решение» (`src/session.test.ts`).

## Диагностика по слоям

Фикстура Browser Runner в `apps/browser-runner/src/sessionDiagnostics.test.ts` запускает `/broken`, `/bad` (HTTP 503) и `/slow` независимо. Сокетная ошибка `/broken` и HTTP-ответ 503 приходят в диагностику без гарантированного порядка, поэтому появление одной записи `state: failed` ещё не означает, что `/bad` уже зарегистрирован. Регрессия `failedOnly` сначала через `expect.poll` дожидается обеих записей и только затем проверяет их статусы; предположение о порядке событий делало прежний тест плавающим.

1. `/api/health` — процесс и HTTP доступны.
2. `/api/session/me` — bearer token и пользователь.
3. `/api/system/capabilities` — сервер видит CPU/RAM и разрешает STT/TTS.
4. `/api/auth/status` — исполнитель видит авторизованный CLI profile нужного пользователя, а не только контейнер сервера; если Claude и Codex разведены по разным executor URL, проверять надо оба.
5. `/api/agents` — machine зарегистрирована, online, версия и telemetry.
6. Browser devtools network — REST status и `/ws` reconnect.
7. Server stdout — Fastify/CLI ошибки; UI console panel — нормализованные LLM events.
8. Agent/tray log — connection, shell, PTY и fs ошибки на удалённой машине.

**Ядро падает с `FATAL ERROR: … heap out of memory` (2026-09-08).** Потолок кучи в контейнере с `mem_limit 1g` —
около 512 МБ; на простое ядро держит ~160 МБ и не растёт, рост — под активностью (ран модели, регрессия
релиза). Первое, что смотреть: `docker inspect … RestartCount`, `docker logs --timestamps | grep FATAL`, что шло
в базе в эти минуты (`ci_runs.started_at`, `project_releases.created_at`), `docker stats` каждые 15 с. Известная
причина: асинхронная запись лога без обратного давления — исполнитель CI и регрессия релиза звали `onChunk`
на каждый чанк, не дожидаясь записи, а регрессия ещё и переписывала полный лог шага с событием таймлайна на
каждый чанк (таблица `project_release_events` — 3 ГБ). Исправлено стоком `ci/chunkSink.ts` (одна запись в
полёте, слияние чанков) и событием только при смене статуса; старые прогресс-события чистит
`releases.pruneProgressEvents()` через 15 с после старта. Вторая найденная причина (12:47 того же дня, уже на Postgres): исходящая очередь WebSocket клиента, который не
вычитывает кадры, — `ws` копит буферы без предела (127 МБ ArrayBuffer в снимке, аллокации из `session.ts`).
Предохранитель в `ws.ts`: при `bufferedAmount` выше `WS_MAX_BUFFERED_BYTES` (8 МБ) соединение рвётся, в stdout
уходит `[ws] исходящая очередь переполнена` со счётчиками кадров по типам — по ним искать источник потока. Очереди
живых сокетов смотреть через инспектор: `process._getActiveHandles()` → `bufferSize`/`_writableState.length`
(скрипт `sockets.cjs` в журнале). Профиль аллокаций живого процесса: открыть инспектор
`docker exec <ядро> node -e "process._debugProcess(1)"` (порт 9229 только внутри контейнера) и снять
`HeapProfiler.startSampling/stopSampling` через `ws` из `/app/node_modules` — скрипт-образец в журнале
`2026-09-08-…-oom-exec-stream.md`.

При «генерация пропала после refresh» проверять `claude.active` и TurnManager, а не только UI. При дублированных событиях — cleanup subscriptions после reconnect. При недоступном TTS/STT — capabilities и cgroup limit до проверки binary.

Эти же слои автоматизирует **самодиагностика чата** прямо из UI: команда `самодиагностика чата` / `/chat-diagnostics` в композере любого разговора прогоняет 11 проверок (transport → backend → model → persistence → store) и публикует пошаговый результат служебными сообщениями в саму беседу, останавливаясь на первом провале с указанием слоя. Быстрый способ проверить весь путь «клиент → сервер → модель → БД» глазами пользователя, без devtools. Реализация и список шагов — [ui.md](ui.md), раздел про самодиагностику.

## Docker

Dockerfile многостадийный: устанавливает workspace dependencies, собирает web, формирует runtime с server source, shared и необходимыми системными binary/libs. Приложение слушает configurable `HOST/PORT`, persistent data монтируется в `VC_DATA_DIR`.

Web build в образе использует same-origin. CLI credentials и пользовательские profiles должны жить в persistent volume; пересборка образа не должна стирать SQLite, модели и auth.

`docker-compose.yml` — основной сервис. `docker-compose.parallel.yml` предназначен для параллельного/альтернативного экземпляра с разнесёнными портами/томами. Перед запуском второго экземпляра проверять уникальность host port и data volume.

## Caddy и TLS

Caddy завершает HTTPS и проксирует HTTP/WebSocket на Fastify. Для microphone APIs браузеру нужен secure context (HTTPS или localhost). Proxy обязан сохранять Upgrade для `/ws` и `/agent`, request host/proto и достаточные timeouts для долгих потоков.

Публичный reverse proxy не должен открывать LAN-only Anthropic gateway без дополнительной аутентификации/ACL. Machine install scripts строят URL из публичной базы, поэтому `VC_PUBLIC_URL`/forwarded host должны соответствовать адресу, доступному самой машине.

## Данные и backup

Резервировать весь `VC_DATA_DIR`: SQLite с WAL/SHM согласованным snapshot, session secret, user CLI profiles, uploads и скачанные модели/голоса по выбранной раскладке. Простой copy только `.db` во время активной записи может быть неполным; использовать SQLite backup/остановку или копировать согласованный набор.

Machine tokens восстановить из hash нельзя. Потеря БД требует перерегистрации машин. Потеря session secret инвалидирует пользовательские bearer tokens, но не пароли и machine token hashes.

Перед обновлением: backup data volume, зафиксировать текущий image/commit, выполнить typecheck/tests/build, затем rolling restart. Схема обновляется идемпотентно при старте; обратимость конкретной миграции нужно оценивать по `database.ts`.

### Operations correlation, metrics and recovery

Core assigns every HTTP request a safe `x-request-id`, preserves a valid incoming
value and returns it in the response. Generated IDs are UUIDs. Service proxies
overwrite the forwarded header with the validated Core request ID; Billing and
Analytics public transports and standalone-service `/internal/whoami` calls carry
the same value. The ID is correlation only and never grants authority. Structured
slow/5xx logs include it while retaining route templates instead of user/resource
IDs, query strings, credentials or bodies.

Admins can read the bounded five-minute status at
`GET /api/admin/operations/status` and Prometheus text at
`GET /api/admin/operations/metrics`. Route labels use registered templates, so
cardinality cannot grow with user IDs. Status raises `http_5xx_rate` after five
recent failures, `http_slow_rate` after ten requests lasting at least two seconds,
and `http_in_flight` at 100 concurrent requests. These endpoints require the
normal live admin session and return `no-store`.

`npm run operations:restore-drill -- <manifest>` performs an actual disposable
PostgreSQL restore with `pg_restore --exit-on-error`, restores copied SQLite
snapshots and runs `PRAGMA integrity_check`, and safely extracts declared file
archives. The JSON report contains only names, counts, sizes and SHA-256 values.
Use `deploy/operations/restore-manifest.example.json` as the schema. A synthetic
custom PostgreSQL dump, Billing SQLite ledger and runner archive passed the real
drill on 2026-09-23.

`npm run operations:backup-retention -- --root <absolute-dir>` is dry-run by
default. It keeps at least two newest recovery points plus daily, weekly and
monthly representatives (defaults: 5 newest, 14 daily, 8 weekly, 12 monthly).
Only direct, non-hidden, real directories are candidates; symlinks and files are
ignored. Review the JSON plan before adding `--apply`. Run a successful restore
drill against the retained set before applying a production retention plan.

## Замер расхода CI-ранов

`node scripts/ci-usage-report.mjs [--db путь] [--since 2026-08-02] [--task ЧАСТЬ]
[--run ЧАСТЬ] [--json] [--context]` — таблица «во что обошёлся ран» по данным БД: стоимость
(настоящая от CLI, иначе оценка «≈», а без прайса — «занижено»), токены в единой
семантике, время рана и работы модели, попытки fix-loop, вызовы инструментов с
разбивкой и отдельно — сколько раз файл читали командой внутри `bash` и сколько
правок шло heredoc'ом. Это инструмент замера, а не сервис: гоняется руками по
прод-БД (в контейнере `--db /data/voicechat.db`), поэтому скрипт, а не ручка API.
Прайс и классификация инструментов в нём — намеренная копия
`packages/shared/src/pricing.ts` и `ci.ts` (скрипт не тянет сборку воркспейсов);
при расхождении источник истины — код, а не скрипт. Вызовы инструментов берутся
из `ci_run_tool_calls`, а у ранов до этой метрики восстанавливаются из ленты по
строкам `[tool_use] имя: …` — такие числа помечены «~». Отказы (`denied`) идут
отдельной припиской «отказов N», а не в «всего»: сам отклонённый вызов уже
посчитан своим видом. Под раном печатаются его стадии — «актуализация базы
знаний на sonnet: $0.18 (3%), запросов 12, модель 3м»: после «модели по стадии»
(см. `features/ci-runner.md`) стадии считают разные движки, и по одной сумме за
ран не видно, кто сколько съел. Методика и вердикт последнего замера — в
`features/ci-runner.md`.

**Контекст на запрос — главная строка про деньги.** У каждого рана печатается
«контекст/запрос ср. Xk, макс Yk» и число запросов к API (`num_turns`): цена хода
равна размеру контекста, умноженному на число запросов, и по сумме токенов ни один
множитель не виден. `--context` добавляет состав контекста в токенах: оценку
директивы задачи и инъекции БЗ, а также верхнюю оценку всего базового промпта
(системный промпт CLI, схемы инструментов и директива) по самому скромному ходу.
Отдельной строки системного промпта CLI в БД нет. Скрипт ещё раскладывает измеренный
живым CLI средний контекст на базовый минимум (это потолок постоянной части: в нём
уже мог быть первый ответ) и средний накопленный хвост диалога. Ответы инструментов
по-прежнему показаны в символах с разбивкой по видам и тремя тяжёлыми ответами:
сервер получает их ровно текстом, без токенизации модели. Они берутся из
`ci_run_tool_calls.chars` и `ci_run_tool_responses`, а у ранов до этих метрик
восстанавливаются из ленты (`[tool_result] … · полный текст`) и помечаются «~» —
оценка сверху, зато сравнимая с новыми ранами.

**Сверка прайса.** На ходах, где известны И настоящая цена от CLI, И оценка по
таблице, скрипт печатает их расхождение: у рана — «прайс +0.2% к факту (по 3)»,
у движка в итоговой строке — суммы оценки и факта с процентом. Пока проценты
около нуля, оценке можно верить и сравнивать движки; уехали — таблица цен
устарела, править `packages/shared/src/pricing.ts` (и копию в скрипте). Колонки
нет там, где сверять не с чем: codex настоящей цены не сообщает ни на одном
ходе, весь его расход в отчёте — оценка. Именно поэтому перекос и жил незаметно
полтора месяца: прайс завышал opus втрое, но у claude в отчёт шла настоящая
цена, а сравнение движков молча сравнивало факт с оценкой по кривой таблице.

## База знаний

Use `npm run kb:context -- "<query>"` before research and `npm run kb:impact` after code changes. Follow the [fragment and review workflow](kb-workflow.md#как-обновлять). Only integrators run `kb:fold`.

## Единый frontend quality gate

The Core/Kanban project browser fixture in `e2e/kanbanStand.ts` always pipes
both child streams through `e2e/standDiagnostics.ts`. Each child retains the last
80 lines; individual lines over 8192 characters are omitted to bound memory.
Startup exit (including signals), spawn errors and health timeouts include the
captured output; health requests have a one-second timeout within the overall
90-second deadline. Effective `VC_INTERNAL_TOKEN`, `VC_MCP_SECRET` and the
fixture admin password are redacted. `VC_E2E_STAND_LOG=1` additionally echoes
redacted, complete lines; it does not bypass capture. Per-stream UTF-8 decoding
and line framing preserve secrets split across chunks. Unit coverage is in
`scripts/stand-diagnostics.test.mjs`, included in `test:tooling`.
No automatic startup retry is applied without evidence of a transient bind race.


`gate:all` delegates to `scripts/full-gate.mjs`: workspace typechecks/tests,
owner-built product/Core UI artifact verification, and retained Core functional
browser integration. It does not run detailed owner scenarios or Web/Desktop
performance measurements. `gate:performance` runs serial Web route budgets by
default; `VC_ELECTRON_TESTS=1` restores Electron measurement. `gate:system` runs
owner-maintained system acceptance. `gate:release` selects these stages from the
release diff as described below. Known budget/measurement edits still select their real browser
measurements directly. The full gate's test stage runs tooling and each workspace
test script as separate processes, with at most three active by default; set
`VC_GATE_TEST_CONCURRENCY` to a positive integer to tune that bound.
`testConcurrency(undefined)` reads that environment variable; it does not bypass
the environment to request the built-in default. The default-value regression
test in `full-gate.test.mjs` saves, clears and restores the variable, then checks
environment overrides and explicit-argument precedence separately. Inherited
runner overrides therefore do not invalidate the default-value assertion.
Workspace output is buffered and printed in manifest order, all failing workspaces are reported,
and `[gate:timing] tests/<workspace>` records individual durations.
Full-gate test runners write isolated `GATE_TEST_REPORT` JSON files (node:test
file lists for tooling, Vitest JSON for workspaces and browser batches). Tooling
keeps the manifest suite inventory while executing its independent parts
concurrently, and gives each node:test invocation its own report, including
prefixed package tests. Reports are collected before temporary
files are removed; failed repository-relative paths are deduplicated across
completed tasks. On failure, the last two lines are exactly
`GATE-FAILED-STAGE: <stage>` followed by `GATE-FAILED-TESTS: <json array>`.
The stage is `tests` for tooling/workspace failures, `browser-integration` for
functional browser tests, or the other full-gate stage name. Non-test failures
(for example, typecheck), missing reports and incomplete reports produce an
empty file list when no failed files were identified. Success adds no markers.
The ordinary
`npm run test` command still runs tooling before workspace tests; parts within
tooling are parallel. Errors and signals stop every stage; timing artifacts live
in `artifacts/gate-timings/`. Functional Core browser suites use at most two workers;
resource timing and native Electron input remain serial. Successful full Core
fallbacks suppress duplicate functional suites, but never suppress explicitly
selected performance suites. Routine settings/onboarding runs do not rewrite the
reviewed screenshots tracked under `artifacts/onboarding/`. Set
`VC_VISUAL_ARTIFACTS=artifacts/onboarding` only when intentionally refreshing that
evidence, or set `VC_VISUAL_FAILURE_ARTIFACTS` to capture failure-only diagnostics.

### Release regression base and owner selection

`scripts/release-gate.mjs --base <production-sha>` (or
`VOICECHAT_RELEASE_BASE_SHA`) refreshes `refs/tags/verified/full-gate/*` from
origin before planning. It selects the newest tag by tagger date only when it is
annotated, names its exact 40-hex commit, contains `gate:all exit 0`, and lies
between production and HEAD by ancestry. A fetch failure or no qualifying tag
keeps production as the base. An unknown production commit still runs all stages.
The selected verified base is printed with the production SHA for auditing.

Core changes still select `gate:all`, but system suites are selected independently
per archive: Core UI, Web Reader and Playwright Reader run only for changed pins
or their Core integration prefixes. `SYSTEM_PATH_PREFIXES` in the release script
is the tested source of truth for those prefixes. Pin comparison reads snapshot,
manifest and lock identities even when the application planner falls back to full.
`gate:system -- --owners webreader,playwrightreader,sislexa-core-ui` accepts any
nonempty subset; omission preserves the complete manual system gate.

Performance runs only for the Core UI pin or the tested
`PERFORMANCE_PATH_PREFIXES` (chat rendering, UI delivery, route measurement and
budgets). Other diffs print an explicit performance skip reason, including in
full Core mode. The narrowed application plan does not duplicate route budgets.
`gate:release:full` remains the explicit all-stage override.

`npm run gate:promotion` captures HEAD, requires a clean committed tree, runs
`gate:all`, rechecks HEAD and tree cleanliness, then invokes the attestation
helper. Promotion orchestrators that already own the full gate can instead
invoke `node scripts/mark-full-gate.mjs <sha>` only after `gate:all` exits zero
for that exact checkout.
The helper creates and pushes the annotated `verified/full-gate/<sha>` tag with
`gate:all exit 0` and an ISO timestamp. It never force-updates tags and propagates
tag/push failures. It is an attestation publisher, not a substitute for running
the gate. The promotion operator must select `gate:promotion` or wire the
post-success helper call in its owning orchestrator; that commissioning is
outside the Core scripts.

`npm run verify:frontend` runs `frontend:build-gates`: product artifact verification,
Core UI artifact verification and browser route budgets. React builds, Storybook
and frontend-internal browser suites now belong to the Core UI owner. Agent and
Desktop implementation tests likewise belong to their owner repositories.

`scripts/frontend-quality.mjs` проверяет workspace dependency graph и циклы, запрет deep imports и product/host/platform/transport leaks, существование root/styles package exports, обязательную Storybook-матрицу пяти модулей, CSS imports/keyframes/unscoped selectors и dynamic imports всех product modules с role-gated Admin. Негативные fixtures и redaction отчёта покрыты `scripts/frontend-quality.test.mjs`. Безопасный машинный отчёт сохраняется в `artifacts/frontend-quality/report.json`; token, Bearer credentials и credential-bearing URLs редактируются.

Bundle gate сравнивает minified JS chunks Web build с измеренным baseline `frontend-quality/bundle-baseline.json`; превышение сообщает chunk, limit, actual, delta и **список файлов группы**, React обязан находиться в одном chunk. Baseline меняется только явной правкой файла.

Route measurements are implemented in `scripts/measure-routes.mjs` and checked by `scripts/route-budgets.mjs`. Complete initial cost is the deduplicated set of observed JS/CSS requests plus the full static-import closure of those resources; shared dependencies and automatically initiated loads therefore count once, while unobserved or missing closure members make the measurement invalid. The versioned report records each unique JS/CSS resource, SHA-256, raw bytes, gzip level 9, Brotli quality 11, static/dynamic chunk edges and a CDP network waterfall. External font CSS is measured too; unavailable required styles fail the run. Uninventoried JS/CSS requests fail closed, including HTTP resources requested by the file-origin Electron renderer. Electron uses a real process and file-origin production renderer; compressed sizes are calculated sizes, while transport bytes are recorded separately. The fixture server uses temporary data and a seeded Markdown/code conversation, not production accounts. Cold runs clear the browser cache; warm runs reload in the same context. Requested bounds and actual per-client renderer viewports/device scale factors are recorded separately, and comparison requires identical recorded conditions. Direct Chat, Account and Settings routes and navigation from Chat are separate scenarios. Optional editor-worker activation runs after route measurements in a controlled host-API fixture.

The S2 U10 Account Identity/Analytics layout correction in Core UI 1.4.4 increases CSS on Account routes only. The reviewed fresh measurement was Web Account navigation 387,679 raw / 67,484 gzip / 54,185 Brotli bytes and Electron Account 384,293 raw / 67,027 gzip / 53,864 Brotli bytes. `frontend-quality/route-budgets.json` raises only the Account CSS ceilings enough to cover those measured values; Chat and Settings limits remain unchanged. The route gate still measures current artifacts and fails on further overruns.

The 0.1.342 preparation measured the newer pinned Core UI artifact after the chat
sidebar and model-control changes. Web Account measured 380,591 JS gzip / 311,742
JS Brotli and 393,473 CSS raw / 68,815 CSS gzip / 55,264 CSS Brotli; shared
Web Chat/Settings CSS measured 387,348 raw. A repeat run received a second
Google Fonts CSS body, raising Account cold/warm raw CSS to 394,709 bytes and
Chat cold/warm gzip CSS to 67,254 bytes. During the temporary Web-only release
policy, the initial user-approved CSS ceiling was 1,000,000 bytes for each raw,
gzip and Brotli Web route metric. It was subsequently doubled as described below.
Electron budgets remain recorded for the opt-in `VC_ELECTRON_TESTS=1` gate.

Core UI 1.4.8 adds Make browser controls to the measured Web Account JS graph.
The 0.1.349 release run measured 1,264,211 raw / 382,098 gzip / 313,116
Brotli bytes there and exceeded the old Account ceilings. On 2026-09-30 the
user requested doubling every route ceiling. The resulting Web CSS ceiling is
2,000,000 bytes per metric and route; all Web and opt-in Electron JS/CSS limits
are exactly twice their reviewed values. The route gate still measures real
assets and fails above those limits.

`npm run frontend:route-gates` measures fresh production artifacts, checks `frontend-quality/route-budgets.json`, writes HTML/JSON reports and a budget diff, and runs real Web route measurements. During the temporary opt-in period, Electron routes and the cross-client baseline comparison run only with `VC_ELECTRON_TESTS=1`. Shared-boundary and panel-loader browser fixtures belong to the UI owner. Linux requires Xvfb and a Playwright browser. Missing routes, resources, fingerprints, chunk edges, waterfalls or runtime provenance, invalid limits and any exceeded JS/CSS raw/gzip/Brotli limit fail with a nonzero status. The gate never writes or raises budgets. Inventories always read current build files and parse their import graphs. Mutable external CSS is identified by both URL and actual body SHA-256. Different responses at one CDN URL remain distinct immutable observations; previous routes retain their original byte costs. Missing CSS bodies and budget overruns still fail. Compression bytes are cached under `artifacts/route-compression`, keyed by source SHA-256, compression settings and Node/zlib/Brotli versions. Every hit validates compressed fingerprints and decompresses to the current source bytes. Missing, stale, corrupt or unwritable cache entries fall back to recompression. `VC_MEASURE_COMPRESSION_CACHE=0` disables this optimization for reference measurements; the old inventory-reuse switch is removed. Negative fixtures are in `scripts/route-budgets.test.mjs`. Reviewed before/after artifacts are in `frontend-quality/measurements/CHAT-473/`: the fixed populated-chat scenario measured initial JS gzip of 1,349,629 → 363,241 bytes for Web and 710,004 → 358,523 bytes for Electron; raw/CSS/Brotli totals, all 16 route runs, graphs, waterfalls and reproduction conditions are retained alongside the diff. Both `frontend:build-gates` and `gate:all` invoke the route gate after verifying owner-built assets; renderer and native preload are pinned owner artifacts.

Группы бюджета сопоставляются по **префиксу** имени файла, и у входного чанка это однажды сработало наоборот замыслу: пакет с точкой входа `index.ts`, вынесенный в **ленивый** чанк, получил имя `index-XXX.js`, попал в группу `index-` — и разгрузка главного чанка (−185 КБ) прочиталась как его рост на 32 КБ. Поэтому группа `index-` теперь меряется по **одному** файлу, на который ссылается `apps/web/dist/index.html`; остальные группы остаются суммой по префиксу (`markdown-` бывает не одним чанком). Оба правила закреплены тестами в `scripts/frontend-quality.test.mjs`. `affected-check` запускает дорогие frontend build gates только при frontend-влиянии; server/runner/agent-only diff их не включает.

The independent-panel upgrade scenario derives a higher patch version from the
actual manifest instead of hardcoding `1.1.0`. Otherwise releasing that very
version turns the upgrade into a no-op and invalidates the test fixture. Host
bundle stability and rejection of corrupted artifacts remain mandatory.

Managed-component integration is covered by the shared schema tests, the
component-runtime HTTP/registry tests, provider tests in each standalone tool,
and `makeBridge/component.integration.test.ts`: real Core/Make listeners preserve
user ownership, reject a component token as user login, observe live revocation,
and recover after credential-file rotation. The deployment tests also require
readiness in both directions for managed installations.

## Ephemeral test listeners

Integration fixtures bind the real server to `127.0.0.1:0` and use the URL
returned by Fastify's `listen`; never probe, close and reuse a supposedly free
port. Remote bridge fixtures start peers first and resolve Core's callback
address at request time through `test/deferredCoreFetch.ts`, retaining real HTTP
transport. E2E child processes report their bound address over IPC using
`e2e/listening-address.mjs`. Restart tests and cyclic startup use the continuously
bound TCP relay in `e2e/listening-server.ts`; backend processes still bind port 0.
Docker chooses the Postgres published port, which the stand reads with
`docker port` after startup. These fixtures own their listeners until teardown.

## E2E Make в реальном Chromium (2026-08-27)

The original Make product scenarios now belong to `sislex/make/e2e`. The remaining
shell split checks moved to `sislex/sislexa-core-ui/system-tests/make.e2e.test.ts`.
Run `npm run test:system` in that owner repository. Its pinned Core fixture creates
a temporary database and chooses a free port; it never uses the user's dev server.
Core retains `npm run e2e:tools` for authenticated loading of published panels.
Missing runtime/browser dependencies fail the system gate instead of skipping it.

**Мониторинг диска (roadmap-4 п.40).** `MakeWorkspaces.diskStats()` через `statfs` корня данных даёт `AdminMakeStats.disk { totalBytes, freeBytes, alert }`, порог тревоги — `MAKE_DISK_ALERT_BYTES` (10 ГБ, столько же с запасом требует проверка места перед релизом `RELEASE_MIN_FREE_KB`). В админке (`UsersAdmin`, блок Make) строка «Диск с данными…» краснеет и получает `role=alert`; в `/api/admin/make/metrics` — гауджи `make_disk_free_bytes`, `make_disk_total_bytes`, `make_disk_alert`. fail2ban и SSH-харденинг прод-хоста (btmp показывал брутфорс) не делались: это системная правка сервера вне репозитория — выполнять только по явному подтверждению.

## Мобильный прогон обходит и доску, и карточку задачи

`scripts/mobile-shots.mts` до этого снимал только список проектов, диалог
создания, настройки и каталог типов — то есть **падающий порог целей нажатия не
сторожил два главных экрана раздела**. Теперь прогон открывает доску проекта
(`9-board`), разворачивает свёрнутую ленту фильтров (`9b-board-filters` —
состояние достижимо только действием) и карточку задачи (`10-task-modal`).
Карточка снимается, только если на доске есть хотя бы одна задача: на пустом
стенде шаг молча пропускается, поэтому перед прогоном задачу надо создать.

## Порог целей нажатия смотрит и ширину — у кнопок без подписи

`scripts/mobile-shots.mts` проверял только высоту, и этого не хватало: крестик
19×40 и фильтр исполнителей колонки 26×40 порог проходили, хотя пальцем в них не
попасть. Теперь у **кнопки без текстовой подписи** (иконка) требуется ещё и
ширина не меньше порога; у текстовых кнопок ширина не проверяется — узкая
текстовая кнопка законна.

Первый же прогон с этой проверкой нашёл два реальных места: `.vc-btn--icon` в
каталоге типов растягивался или сжимался по флексу, а `.jcol-filter-button` был
26px в ширину, потому что `min-width` стоял на позиционирующей обёртке
`.jcol-assignee-filter`, а не на самой кнопке. **Общий вывод:** размер цели
задавай на том элементе, который принимает нажатие, — на обёртке он ничего не
гарантирует.

## Экраны приглашений в прогоне снимков требуют живого токена

`1-invite-anon`, `7-invitations-inbox` и `8-invite-authed` снимаются, только если
переданы `VC_SHOTS_INVITE` и у пользователя есть **своё** приглашение. Без этого
шаги молча пропускаются — и до 29.08.2026 они не измерялись ни разу, хотя скрипт
их умеет. Как подготовить стенд: создать приглашение на адрес, которым владеет
тестовый пользователь (тогда оно попадает и в его список, и в Mailpit), достать
токен из письма по ссылке `#/project-invite/<token>`.

Первый же прогон с токеном нашёл три дефекта: кнопки «Войти и принять» /
«Зарегистрироваться» были 34px, «Принять»/«Отклонить» в списке приглашений —
25px, а экран приглашения у вошедшего не открывался вовсе.

## Прогон снимков дошёл до чата и настроек

`scripts/mobile-shots.mts` ходил только по разделу «Проекты». Добавлены `11-chat`
и `12-settings` — чат самый частый экран приложения, а окно настроек открывают
все, и порог целей нажатия их не сторожил. Ловушка обхода: предыдущий шаг
оставляет открытым окно настроек, и его оверлей перехватывает нажатия — перед
новыми экранами окна закрываются Esc, иначе следующий клик ловит таймаут.

**Первый прогон нашёл десять мелких целей в чате** (правки не делались, список на
будущее): селектор проекта 36px, фильтр чатов 40×32, заголовки бесед 36px и 18px,
бейдж режима 23px, свёртка карточки задачи 22×16, «Открыть задачу» 25px, скрепка
и кнопка отправки 32×32, переключатель режима 36×21. Раздел «Проекты» при этом
чист — там порог доведён до 40px ранее.

**Контракт хранилища сессий и e2e устройств.** `@voicechat/sessions-core/testing`
экспортирует `sessionStoreContract` — набор кейсов, который прогоняется дважды:
на `InMemorySessionStore` (в самом ядре) и на SQLite-адаптере
(`apps/server/src/users/sessionStore.test.ts`). Реализация обязана брать время из
своих часов: контракт двигает их сам, поэтому кейсы про TTL, экономию записей при
`touch` и чистку не зависят от настенного времени. Браузерный сценарий —
`npm run e2e:sessions` (`e2e/sessions.e2e.test.ts`, нужен собранный `apps/web/dist`):
один сквозной случай — живое появление входа с другого устройства; отзыв сессий
и отказ в доступе проверяет серверный `session.test.ts`. Порт e2e берётся у системы (`listen(0)`) — со
случайным портом из узкого диапазона тест иногда подключался к не добитому
серверу прошлого прогона и падал на чужих данных.

## Electron route measurement portability

`scripts/measure-routes.mjs` resolves the installed desktop Electron package's
exported executable path. Do not hardcode `dist/electron`: npm installs a macOS
application bundle or a Windows executable on those platforms. Route measurement
must exercise the real installed renderer when `VC_ELECTRON_TESTS=1`; OS
differences do not justify changing desktop thresholds. The default temporary
Web-only gate records Electron as skipped explicitly.


The September 20 sislexa extraction review found separate, pre-existing numerical
budget drift: eleven local initial Web files matched deployed 0.1.310 by SHA-256,
but exceeded the old CHAT-473 limits. The evidence and fresh Web/Electron report
are retained in `frontend-quality/measurements/sislexa-extraction/`. Reviewed limits
were reset only where exceeded, with 0.2% plus 100-byte rounding headroom. Optional
module exclusions and the original CHAT-473 comparison remain enforced; the gate
still cannot change its own budgets. No production Electron comparison was available.

The historical CHAT-473 comparison is environment-specific (Node/compression
versions and actual Electron viewport). The route gate selects exactly one
reviewed report matching every condition, compression setting and tool version:
the original Linux report, the extraction's 1280x774 macOS report, the
component-QA Web/Electron report under
`frontend-quality/measurements/component-qa-chat-sync/`, or the CHAT-495 MacBook
M1 report under `frontend-quality/measurements/chat-495-macbook-m1/`. The
component-QA baseline records Node 22.19.0, zlib 1.3.1-470d3a2, Brotli 1.1.0,
Chrome 151.0.7922.34, Electron 33.4.11, a 1440x900 Web viewport at scale factor 1
and a 1440x872 Electron viewport at scale factor 2. Its 16 routes, 152 resources
and both editor activations form a complete report; all 96 existing route-budget
checks pass without changing `frontend-quality/route-budgets.json`. It supersedes
the previously registered `chat-accounting-runtime` candidate with the identical
runtime signature so the registry still has exactly one match. Thus, for a
component-QA run that previously failed baseline selection with `found 0` on
this exact runtime, the supported baseline is
`frontend-quality/measurements/component-qa-chat-sync/before.json`; another
`found 0` means at least one condition, compression setting or tool version has
drifted and must not be bypassed by choosing a merely similar report. The
CHAT-495 baseline covers its distinct Node/compression tools and measured
`1382x842` Electron viewport at scale factor 2. Unknown or ambiguous
environments still fail; `artifacts/route-budgets/diff.json` identifies the
selected baseline and contains both budget and baseline comparisons.

Route measurement cleanup first sends `SIGTERM` to its fixture server, waits up to
five seconds, and then escalates to `SIGKILL`; a server retaining open connections
must not leave `gate:performance` waiting indefinitely after measurements finish.

The Electron measurement window remains visible but opens without taking focus
and ignores native workstation mouse input. Playwright still drives its real
renderer through CDP, parking the pointer at a neutral corner before navigation
and after sign-in. This keeps the no-optional-intent scenario isolated from
accidental account/settings hover preloads while retaining resource exclusions,
viewport comparisons and all size limits.

The September 23 Core 0.1.331 release gate observed a larger, separately
fingerprinted Google Fonts CSS response on the direct Electron Settings cold and
warm routes. Immutable application CSS fingerprints were unchanged. Those two
raw-CSS limits were reviewed from 385500 to 386900 bytes: the observed 386127
bytes plus 0.2 percent, rounded up to 100 bytes. Compressed limits, JS limits,
Settings navigation and forbidden-resource checks were not relaxed. Evidence is
retained in `frontend-quality/measurements/google-fonts-variation-20260923/`.

The Core web-host gate owns the retained sessions, settings, projects and Git-pane
browser suites. A catalog regression check enumerates every remaining Core E2E
file and requires full-gate scheduling; route-budget and lazy-boundary suites run
through `frontend:route-gates`. Reader input component and Foundation accessibility
helper regressions run only in their owner repositories.


The final consumer audit additionally moved retouch engine/editor suites to Image
Studio 1.1.2, SQLite session-store and fifteen account cases to Identity 1.3.1,
and CLI/history suites to Runner 0.3.1. Core retains account-cache/performance,
TTS metric observation and HTTP/WS/resource integration checks. Its Vite 5 test
loader maps Node's newer `node:sqlite` builtin to the actual native module for
published Runner contract checks; no database fake replaces that owner runtime.

The final Shared audit removes 24 persisted-CLI parser cases and their unused
implementations from Core. The original files match Runner's contract tests
verbatim; Core retains five conversation-resume mapping cases using runner DTOs.
Two account-store lifecycle cases move from Core's mixed database suite to
Identity's store suite; cross-domain deletion remains a Core integration check.

## Browser test plan

Manual click-through checks of every component live in `docs/test-plan/<library>.json`, one file
per library (`core-ui`, `chat`, `identity`, `billing`, `storage`, `core`, `llm-runner`, `make`,
`kanban`, `image-studio`, `web-reader`, `playwright-reader`, `voice`, `analytics`). Each check has
`id` (`<library>.<area>.<name>`), `title`, click `steps`, `expected`, `role`
(`guest`/`user`/`admin`), `builds` (`minimal` — the sislexa.by build with Identity, Billing,
Chat/Required and storage; `full` — the complete production), `needsModel` (spends model turns)
and `priority` (`smoke`/`core`/`extended`). The schema is `TestPlanLibrary` in
`packages/shared/src/testPlan.ts`; `apps/server/src/routes/testPlan.test.ts` validates every file,
so a malformed plan fails the gate. Admins read it through `GET /api/admin/test-plan`
(`defaultBuild` is `minimal` when the deployment has no Make) and the Core UI page `#/test-plan`.
Whoever changes user-visible behaviour adds or updates the matching checks in the same change.
