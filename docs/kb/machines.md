---
updated: 2026-12-25
checked: a7cbda58d
title: Машины: компаньон-агент, политика, PTY, проводник
areas:
  - apps/server/src/agents
  - apps/server/src/db/database.ts
  - apps/server/src/db/repos
  - apps/server/src/db/schema.ts
  - apps/server/src/mcp
  - apps/server/src/manifests.ts
  - apps/server/src/machines
  - apps/server/src/machinesBridge
  - apps/server/src/routes/agents.ts
  - apps/server/src/routes/projects.ts
  - apps/server/src/routes/rest.machines.test.ts
  - apps/server/src/turns.textOnlyMachine.test.ts
  - apps/server/src/preview
  - apps/server/src/releases/targets.ts
  - packages/shared/src/agentProtocol.ts
  - packages/shared/src/ipc.ts
  - packages/shared/src/manifests.ts
  - packages/shared/src/projects.ts
  - packages/shared/src/migration.ts
  - packages/shared/src/protocol.ts
  - packages/shared/src/release.ts
  - apps/server/src/storageMigration
---

# Машины: компаньон-агент, политика, PTY, проводник

Remote MCP registrations resolve tool descriptions through the attempt's
`builtinSet` when present. The tool schemas and handlers stay in Core. A lab
conversation with isolated effects advertises the write schema while the lab
gateway handles the private file operation.

## Operator machine selection

`operatorMcp.ts` resolves an exact, case-insensitive unique display name among
the actor's usable machines, while preferring an existing ID. Availability and
access are still checked. A laboratory-pinned machine must match the pinned ID
and conversation target; it is never resolved to a different machine by name.

## Studio descriptions and laboratory transport

Core-owned remote, console, history, screen and media tool descriptions now use
the per-attempt builtin resolver. Schemas, command policies, machine selection
and permission checks remain in their handlers. Remote bash/read/grep descriptions
substitute their runtime limit markers. In laboratory conversations, a write
schema may be advertised with an inert handler: the laboratory gateway owns the
private file action. See [built-in runtime](server-internals.md#built-in-text-runtime).

Attempt snapshots inspect workspace metadata through existing agent fsList
access. Unavailable inventory produces incomplete evidence rather than a claim
that no files changed; snapshot file lookup preserves the distinction between
not found and unreadable content.

## GitHub access and git.run

Core's GitHub service accepts an owned Make conversation ID or a legacy Core
project ID. It requires `db.machines.canWriteAgent(user, machine, project)` before
obtaining credentials; for Make, `project` is the conversation's optional project binding.
`AgentRegistry.gitRun` forwards a structured `git.run` request, correlates both
request and agent identity, and rejects disconnects/timeouts. The maximum
operation timeout is 300 seconds, plus five seconds for delivery. It bypasses
machine command/event logging and redacts output before resolving; agent error
messages are replaced by fixed codes. The MachinesService port, internal RPC
allowlist and HttpMachines bridge support the same method in remote mode.

See [GitHub data and access](data-auth.md#github-access) for encryption and
[wire contracts](protocol.md#github-access) for the exact envelope. Credential
helpers, cwd sandboxing (`VC_AGENT_PROJECTS_DIR`, default `~/sislexa-projects`) and executing
Git live in the agent (0.28.0+). Production passes `VC_GITHUB_APP_ID`,
`VC_GITHUB_APP_INSTALLATION_ID`, `VC_GITHUB_APP_ORG`, `VC_GITHUB_APP_KEY_FILE` and
`VC_GITHUB_TOKEN_KEY` from the checkout `.env` through `docker-compose.yml`; the App key lives in
the Core data volume (`/data/secrets/github-app.pem`).


## Remote screen and browser

Camera, microphone and speaker access is controlled by the strict
`policy.remoteMedia` object: it has three independent boolean grants and
defaults to all off. Only the machine owner or an administrator can change or
use these grants; project sharing does not extend them. Core strips
`remoteMedia` from agent-originated policy edits. Registration and later
policy frames include a localized `remoteMediaNotice` listing every enabled
device category, so the agent can show the system notification. The contract
and per-command grant mapping live in `packages/shared/src/remoteMedia.ts`.

REST and MCP share `executeMedia` from `apps/server/src/agents/remoteMedia.ts`:
it reloads the stored policy for the actor, checks the relevant device grant,
strictly validates both command and agent result, and records the action in the
machine journal without media bytes or the agent's private error text. Device
discovery is allowed when any media grant is enabled. The REST surface is
`GET /api/agents/:id/media/devices` plus
`POST /api/agents/:id/media/:action`: snapshot returns JPEG bytes, record
returns the agent's validated `audio/*` bytes for a 1–30 second capture, play
accepts JSON base64 audio up to 5 MiB before encoding, and stop controls the
speaker. Core sends the corresponding `media.*` command and accepts exactly
one `media.result` shape: `ok: true` with `result`, or `ok: false` with
`error` and an optional `code` for older-agent compatibility. The allowlisted
codes permission_pending, permission_denied, device_missing and browser_missing
survive AgentRegistry, executeMedia and REST as a separate `code` field.
REST keeps HTTP 502 for device failures and returns the safe code as `error`;
arbitrary agent exception text and unknown codes remain masked as media_failed.
Partial-device hints preserve their optional code and settingsUrl.
`AgentRegistry` correlates replies by both machine and request ID and
cancels pending work on permission revocation, disconnect, or the 60-second
timeout.

For the selected live chat turn, enabled grants expose
`machine_camera_snapshot`, `machine_microphone_record`, and
`machine_speaker_say`; camera and microphone return native MCP image and audio
content. Speaker playback is omitted in read-only mode. In a writable turn,
`machine_speaker_say` either forwards supplied base64 audio to `media.play`
or accepts text and an optional voice. The text path requires the conversation
account's `voice.tts` capability, asks the existing Core `TtsClient` for WAV
(using the default voice when omitted), then sends that WAV to the agent.

An ordinary chat without a workspace (Chat/Required, the public minimal build) gets
`machine_look` (`apps/server/src/mcp/machineLook.ts`), `machine_listen` and `machine_say`
(`machineSound.ts`) in the conversation file channel: one camera photo or screenshot, up to 30 seconds of
microphone as recognized text, up to 600 characters spoken aloud, on a computer the user owns. They have no commands or file access and ignore
the administrator's right to other machines. The agent policy (each `remoteMedia` grant, `remoteScreen`
`view` or `control`) decides; every call is journaled and the picture is attached to the answer.
Sound also needs the account's `voice.stt` or `voice.tts` capability. Listening asks the agent for WAV
(`media.record` with `format: 'wav'`, agent 0.34 or newer), feeds the STT runner and keeps no recording.
Without a computer, connection or permission a tool returns a reason the model repeats to the user.
A failed screenshot asks the agent for `screen.capabilities` and returns its hint, with advice for that system only.

An operator turn (`assistantMode: operator`) also gets `machine_look`, next to the history tools: the turn grant
carries `look: true`, set in `turns.ts`. Other workspace turns see the screen only through the remote server of the
selected machine (`machine_screen_capture`).

`machine_act` (`machineAct.ts`) adds mouse and keyboard under `remoteScreen: control`: 1-10 steps, then a new
screenshot, at most 60 series per turn. Points are pixels of the last picture the model saw; Core converts them to the
agent frame, checks all of them before the first step and refuses a point without a picture. Stopping the turn stops
the next step, and an interrupted drag releases the button. The tool text tells the model to ask before purchases,
messages, deletion, installation and settings, and never to enter secrets; this is an instruction, not a server check.

Core stores `remoteScreen` in the machine policy. Missing or invalid values mean
`off`. Only the owner or an administrator can enable access via
`POST /api/agents/:id/policy` or use the enabled features. Agent-originated
policy updates cannot change this field. `browser` allows browser commands,
`view` adds screen capabilities and capture, and `control` adds screen input.
When enabled, registration and policy frames include `remoteScreenNotice`
for the agent to display as a system notification.

See `packages/shared/src/remoteScreen.ts` for requests and results.
Core exposes `GET /api/agents/:id/screen/capabilities` and
`POST /api/agents/:id/{browser,screen}/:action`. AgentRegistry matches replies
by machine and request ID and cancels pending requests on revocation.
The machine log records method, actor and outcome without input or image bytes.
REST and MCP accept Agent 0.31 acknowledgements for browser navigation,
clicks, typing, key presses, closing a session and screen input. Core returns
`{ ok: true }` for these actions. See [result validation](server-internals.md#machine-screen-command-dispatch).

The remote MCP bridge resolves the selected machine and actor from the live
chat turn token, including turns without attachments. It filters the six
`machine_browser_*` tools and `machine_screen_capture` / `machine_screen_input`
on each request. Read-only turns expose only screenshots, capture and AX tree.
REST returns image bytes and MCP returns image content.

## Browser window ensure transport

`AgentRegistry.ensureBrowserWindow` sends `{t:'browserWindow.ensure', requestId, version, url}` to agents >= 0.26.0 unless `browserWindows` is `off`. It accepts validated `browserWindow.status` only for the matching request and agent. Ready/error settles the promise; timeout is ten minutes, and disconnect settles pending requests with `machine_disconnected`. `MachinesService` exposes the operation and subscription; the separate machines process forwards progress as `kind:'browserWindow'`, and `HttpMachines` mirrors it. Core's owner-scoped preparation and selection are documented in [Make browser](features/make-browser.md#headed-windows-on-the-users-machine).

## Model API stand execution

Before resolving or writing chat image storage, `turns.ts` calls
`hasImagesToRelocate`. Plain answers and images already associated with an agent
skip relocation, so an offline storage machine does not append an error to an
unrelated text answer. The separate text-only `systemPrompt` does not grant
machine or remote-tool access.

On a model API stand, machine execution requires a live tool transit, workspace
mode and `VC_CHAT_TEXT_ONLY` disabled. The [Chat file tools](llm.md#storage-backed-chat-attachments)
use Storage directly. [Web tools](llm.md#web-tools-in-chat-turns) also
work without a machine and require no agent permissions. Chat saves generated PNGs and other files without
resolving a machine or relocating images to machine storage. Saved machine bindings,
agent connections and PTY/file API authorization are independent of this choice.

## Release train build machine

For `release_train_resume`, Core resolves the original build agent from the
project's operator journal and checks machine access and availability.
A conflicting `agentId` returns `machine_mismatch`. The deployment target
does not select the build machine. See [operator tools](features/kb-usage.md).

## Operator handoff (SK-115)

Core exposes the administrator-and-machine-owner route described in
[the handoff contract](protocol.md#operator-handoff). AgentRegistry keeps pending
switches in memory, correlates replies by request ID and agent ID, and resolves
an unanswered request as failed after the requested timeout plus five seconds.
An offline agent rejects dispatch. The target token is sent to the agent but is
omitted from the response and the route's audit fields.

Review since `592879f34` also covers shared MCP areas: explicit absolute owner
roots extend file read/grep/edit only on the URL-selected machine; relative paths
remain cwd-relative and traversal/root-directory grants are rejected.
`HistoricalEvidence` verifies an authorized immutable journal through injected
ports, with an 8 MiB cap and authorization checks before and after streaming;
results disclose hashes and sizes, not journal bytes. Widget confirmations now
expire with an explicit event and reject late replies. Model-price seed additions
do not change machine credential storage or access checks.

Module details: `agent:README.md`
Module details: `core-ui:README.md`

## Выбор backend для файлов чата

With Core file storage enabled and `Settings.chatFilesBackend=storage`, uploads
go into the conversation folder of the owner's tool space (`kind=chat`,
`ref=tool:<applicationId>`). They return a storage reference without `agentId`.
Core checks user access on reads. Machine and workspace bindings are unchanged.
См. [server-internals](server-internals.md) и [shared](shared.md#filestorage-contract).

## Managed task process cleanup

Core's `mcp/runProcesses.ts` accepts `terminationGraceMs` for both supervised
commands and sweeps. It defaults to ten seconds between SIGTERM and SIGKILL;
PID/start/PGID validation and exclusive-group ownership still guard signalling.
The real-process fixture uses a 200 ms grace period. See the
[process registry](features/ci-runner.md#temporary-cleanup-process-registry-sk-93)
for lifecycle ownership and sweep admission.

## Agent artifact ownership

Core starts without checking or importing the Agent installers. On each public
script request, `apps/server/src/routes/agents.ts` checks for
`@sislexa/agent/installers/windowsInstall.ts` and dynamically imports
`@sislexa/agent/installers`. The shared entry point re-exports the Windows
module on every OS, so a missing file affects all five script downloads.
Check, import and generation failures return HTTP 503 with
`{"error":"Agent installer unavailable"}` and `Cache-Control: no-store`.
The process log retains the route and error, including the resolved path and
quarantine advice for a missing Windows file. Core does not restore files or
change antivirus settings. See `checkAgentInstallation.test.ts` and
`routes/agents.installers.test.ts`.

The companion runtime and its installers now live in `sislex/agent`. Protocol
and capability minimum versions come from `@sislexa/agent-contracts`. Core serves
the released `@sislexa/agent/voicechat-agent.cjs` bytes without esbuild or local
Agent source. The owner gate executes that exact bundle against a temporary WS
server and verifies registration/command execution; it also checks the VPN guard
entry and retains the optional native PTY/fallback tests.

Core retains the machine registry, user/token authorization, orchestration and
server/agent integration tests. Shared only re-exports the published machine
contract to keep previously released Make/Reader/Identity/UI consumers compatible;
there is no local protocol implementation or duplicate owner unit suite.
Desktop installer lookup uses configured `VC_AGENT_APP`, `VC_DESKTOP_APP` and
`VC_LOGIN_APPLICATION`, or matching `artifacts/` directories. Removed source
folders are never an installer discovery dependency.


**Консоль с ассистентом (`assistantKind: 'console-reader'`) — правила хода.** Каждый новый разговор консоли автоматически получает встроенный `assistantMode: 'console'`, независимо от общего default-пресета. По наполнению этот режим совместим с Workspace, но сервер разрешает назначать его только `console-reader`; старые консольные разговоры в Workspace продолжают работать без миграции. Терминал
уже открыт справа, поэтому сервер убирает из промпта инструкцию чата «Открывать терминал»
(`turns.ts`, фильтр по `kind === 'console'`) и вырезает tool-блок console из ответа, а стор
не перехватывает фразу «открой консоль» (`maybeOpenUtility` пропускает console-reader).
Системный хинт раннеров (`claudeCli.ts`/`codexCli.ts`, ветка `consoleMcpUrl`) требует
выполнять команды пользователя в видимой консоли (`console_run`), а `mcp__remote__bash`
и прочие обходные инструменты — только по явной просьбе «в фоне»/«незаметно».

«Машина» — хост пользователя с запущенным `@voicechat/agent`. Он даёт модели
выполнять команды **там**, а не на сервере, плюс файловый проводник, живой
терминал и телеметрию.

## Подключение и жизненный цикл

Core accepts optional top-level `agent.register` instance metadata defined in
`packages/shared/src/agentProtocol.ts`: `instanceId` (random per process), `pid`,
`hostname`, `startedAt` (Unix milliseconds) and `role` (`service`, `manual`
or `handoff`). Registration, inbound messages and matching pongs refresh the
connection activity timestamp. If the incumbent was active during the last 45
seconds and both registrations contain complete metadata for different instances,
`AgentRegistry` sends both peers `agent.duplicate` with the other instance and
its version. A service process beats handoff/manual; peers of equal role are
ordered by newer semantic version, then earlier `startedAt`, then the incumbent.
The winner receives `stay`; the loser receives `exit` and WebSocket close 4009.
The machines proxy preserves 4009 so the losing agent can treat it as a terminal
duplicate decision. A same-instance reconnect, a stale incumbent or incomplete
legacy metadata keeps the compatible replacement behavior.

`AgentRegistry` also records live replacements per machine. The sixth within 60
seconds selects the accepted connection as the cooldown winner, marks the machine
as duplicated and rejects other connections for 30 seconds. An identified loser
still receives `agent.duplicate { action: 'exit' }` and close 4009; a rejected
legacy connection, which cannot participate in arbitration, is closed with the
retryable 1013 code. The threshold occurrence emits one `agent_duplicate` record
to both `security_events` and `machine_events` (the writes are independent), and
the warning includes both PIDs when known.

Connection health is held in memory for ten minutes. `healthOf` reports accepted
reconnections in that window plus `duplicate` and an optional warning; expiry
notifies list subscribers. REST and pushed machine lists carry this value as
`health`, the remote machines mirror preserves it, and the project MCP `machines`
tool prints the reconnect count and duplicate warning. These are the operator-facing
checks for a ping-pong connection even when ordinary Core logs do not show every
registration. The implementation is in `apps/server/src/agents/registry.ts` and
the audit boundary is in `apps/server/src/agents/wsAgent.ts`.

Core-terminated TCP streams (`agents/coreTunnel.ts`) install a permanent
`error` listener in their constructor and log failures with the
`[core-tunnel] stream failed:` prefix. `AgentRegistry.unregister` destroys
only that machine's streams with `Machine disconnected`; the same listener
handles the 15-second connection deadline and peer `tunnel.error` /
`tunnel.connectionError` frames. It remains present before a consumer attaches
and after the consumer removes its own listener, while subscribed consumers
still receive the original error. Destruction clears the deadline and flow
control poll, removes the registry entry and sends tunnel end/close frames.
`coreTunnel.test.ts` covers all four failures with absent, subscribed and
detached consumer listeners, and verifies another machine's tunnel stays open.

Core probes registered sockets every 15 seconds (`monitorAgentSocket` in
`agents/wsAgent.ts`). The pong deadline defaults to 45 seconds and is configured
by `VC_AGENT_PONG_TIMEOUT_MS` (positive milliseconds; invalid values use the default).
Every inbound application message refreshes a pending deadline synchronously,
before queued application processing, so output cannot starve the pong behind it.
Outgoing data and unmatched pong frames do not refresh it. A silent connection
is removed within 60 seconds by default; ping failure also unregisters immediately.

Transport disconnect preserves pending exec and execStream entries for
`VC_AGENT_EXEC_RECONNECT_GRACE_MS` (default 30000 ms, zero disables grace).
Registration of the same authenticated agent cancels the grace timers: subsequent
chunks and completion use the original execId. Core never resends exec.start.
Explicit disconnect/removal rejects immediately, including while already offline.
Command guard deadlines and cancellation still apply during grace. This is a
Core-side grace period, not a replay protocol: output/completion lost by the
companion is not recovered, and an agent that cannot resume still reaches the
original command timeout. Other RPCs and tunnels retain immediate cleanup. The remote-machines proxy monitors both its companion
and upstream sockets because `ws` answers control frames on each local leg:
an automatic pong from a healthy proxy is not evidence that the companion is
reachable.
Cleanup passes the socket identity to `AgentRegistry.unregister`; delayed close
events and messages from a replaced socket cannot evict or affect its successor.

The pinned companion already has a client-side heartbeat: ping every 15 seconds,
terminate after 30 seconds without inbound frames, then reconnect with backoff
starting at one second after successful registration. Core's
`wsAgent.test.ts` exercises the published companion against a silent server,
then verifies exec after automatic reconnect; server tests use fake time to
verify silent eviction, delayed pong with continuous data, reconnect grace and replacement races.
`machinesBridge/proxy.test.ts` covers silent upstream and downstream legs.

Agent messages are serialized in `agents/wsAgent.ts`. An Identity audit RPC
failure during registration, rejection or an update offer is logged and closes
only that connection with WebSocket code 1013 (retry later), without a permanent
`agent.denied` response. Pong persistence failures use the same boundary. Close
clears the ping timer and unregisters before awaiting the last-seen write; a
failed write is logged. In-flight registration cannot resume after close.
`AgentRegistry.onChange` contains both synchronous exceptions and rejected
subscriber promises, so an async machine-list refresh cannot crash Core.

The owner can rename a machine with `PATCH /api/agents/:id` and `{ name }`.
Names are trimmed and must contain 1–120 characters (otherwise 400).
The ownership-scoped database update returns 404 for missing or foreign machines.
Success returns `{ id, name }`, updates the live registry name and emits its
change event without disconnecting the agent or rotating its token. The name is
stored in `agents.name` and is available while the machine is offline.
Route coverage is in `routes/rest.machines.test.ts`.

Агент коннектится по WS на `/agent` и шлёт `agent.register{token, version}`.
Сервер (`apps/server/src/agents/wsAgent.ts` + `registry.ts`) сверяет хеш токена с
таблицей `agents` и отвечает `agent.registered{name, policy}` либо
`agent.denied{reason}`. Токен показывается пользователю **один раз** при создании
машины (`AgentCreated.token`), в БД лежит только `token_hash`; отзыв — удаление
машины. `AgentRegistry` держит подключения **в памяти** (перезапуск сервера = все
машины офлайн до переподключения); онлайн-список пушится клиентам сообщением
`agents`. Агент переподключается сам с backoff до 30 с.

Three installation options are the published standalone `voicechat-agent.cjs`,
the tray client, and source execution in `sislex/agent`. Core serves the owner's
bundle through `agents/agentScript.ts`; it never embeds an address or token.
Connection credentials are supplied at launch using `VC_AGENT_SERVER` and
`VC_AGENT_TOKEN` or a connection string. Android uses Termux and the public
`/api/agents/install-android.sh`, generated by the owner's `installers/androidInstall.ts`.

Windows — cmd installer `/api/agents/install-windows.cmd` (owner:
`installers/windowsInstall.ts` in `sislex/agent`, 0.27+). It needs **no PowerShell
and no WSL**: downloads with the system `curl.exe`, unpacks with `tar.exe`, checks
SHA-256 with `certutil`. It pins Node.js 22 and **PortableGit** (MinGit has no
`bin\bash.exe`) under `%LOCALAPPDATA%\voicechat-agent`, writes `run.cmd` with
`VC_PTY_SHELL` (Git Bash), Node on `PATH` and a pid file, and autostarts through
HKCU `Run` → `wscript` → hidden `run.cmd`. The agent itself skips the WSL launcher
(`System32\bash.exe`) when picking a shell, so terminal paths are Windows paths.
`/api/agents/install-windows.ps1` stays as a compatibility wrapper that downloads
and runs the cmd installer. The copied command (`installCommand`) is one
`cmd /d /c "cd /d %LOCALAPPDATA% && curl.exe … && vc-agent-install.cmd <conn>"`
line that works from cmd.exe and PowerShell. The public path list lives in Identity,
so Core answers the cmd route in `onRequest`, before the auth guard.

Self-update (`updateAgentOnMachine` → `windowsDetachedUpdate`) follows the shell in
telemetry: Git Bash runs the same line with `MSYS2_ARG_CONV_EXCL='*'` (otherwise
`/d` and `/c` turn into drive paths), a degraded cmd.exe agent runs it directly,
both with `--detach` (the installer restarts itself via `start /min` and logs to
`%USERPROFILE%\voicechat-update.log`). Agents without shell telemetry keep the old
PowerShell path to the ps1 wrapper.

Предупреждение обязано
говорить цену вслух: агент на машине **останется запущенным**, но подключиться
больше не сможет — `agent.denied`, и нужна переустановка с новым токеном.
Действие уходит в `deleteAgent` стора → `DELETE /api/agents/:id`, после чего стор
перезагружает список (`refreshAgents`) и строка исчезает.

Удаление чистит **все ссылки на машину**, иначе висячий id уводил бы ход на
машину, которой нет. `db.deleteAgent` выполняет очистку одной SQLite-транзакцией:
сначала удаляет `chat_storage_bindings` и `conversation_workspaces`, потому что
обе таблицы имеют `ON DELETE RESTRICT` и на `agents`, и на
`machine_storages`; затем удаляет workspace-lock, обнуляет nullable-ссылки
CI/workspace, `conversations.exec_target`, проектные
`default_agent_id`/`production_agent_id` и персональные
`settings.execTarget`/`settings.defaultAgentId`; последним удаляет `agents`.
`project_machines`, shares, пользовательские project-default и storages уносит
`ON DELETE CASCADE`, а `login_enrollments.agent_id` — `SET NULL`. Исторические
`merge_runs` и `task_repositories` сохраняют обязательный snapshot `agent_id`
без FK и не удаляются. При ошибке весь набор откатывается. После commit
`registry.disconnect` разрывает живое соединение; токен удалённой машины больше
не проходит регистрацию. Успешный `DELETE /api/agents/:id` отвечает `{ ok: true }`;
повторный запрос, отсутствующий id и попытка удалить чужую машину одинаково дают
контролируемый `404 { error: 'not found' }`, не раскрывая наличие чужой записи.

## Enrollment первой машины

`login_enrollments` хранит только SHA-256 одноразового секрета, владельца,
`expires_at`, `consumed_at` и созданный `agent_id`. Выпуск и status требуют
web-сессию; status ищется одновременно по correlation id и текущему user id.
Redeem публичен для установленного приложения, но авторизуется 256-битным opaque
секретом. Транзакция проверяет срок и `consumed_at IS NULL`, создаёт ровно одну
машину, фиксирует погашение и обновляет персональный `settings.defaultAgentId`.
Повторный, неизвестный или просроченный секрет отвечает конфликтом и не создаёт
машину.

Реестр артефактов сейчас содержит только `macos/arm64` и указывает
на отдельный login-application DMG; download endpoint отдаёт его напрямую с
`application/x-apple-diskimage` и attachment filename. Путь задаёт
`VC_LOGIN_APPLICATION` либо autodiscovery `apps/login-application/release`;
неподдерживаемая пара и отсутствующий файл — явные 404.

## Tailscale VPN management (CHAT-465)

The shared contract lives in
`packages/shared/src/vpn.ts`; agent capability `vpn` requires version 0.18.0.

Routes are registered alongside the existing agent routes, including in the
standalone machines process:

- `POST /api/agents/vpn/network`: explicit tailnet name and administrative
  API credential; validates device access and an ETag-protected policy write.
- `GET /api/agents/:id/vpn`: owner-only inspection and eligible gateways.
- `PUT /api/agents/:id/vpn`: desired mode, sislexa gateway ID, LAN setting,
  operation ID and expected revision.

`machine_vpn_networks` belongs to the machines repository. Its unique tailnet
column prevents attaching the same named network to two sislexa owners. A
per-owner generation CAS serializes changes across both endpoints, while
machine revisions correlate observed attempts after reconnect. The JSON state
stores verified node-ID/address bindings, desired state, operation state and
the exact grants managed by sislexa. Names are never identity proofs. Project
sharing does not grant VPN management rights. Self-selection, dependent gateway
changes and stale revisions are rejected. Explicit off can supersede an
unresolved operation and does not call the administrative Tailscale API.

### Environment machine-to-machine grants (C23)

The machines port and internal RPC expose
`ensureEnvironmentGrant(owner, { projectId, environmentId }, machines, ports)`,
`removeEnvironmentGrant(owner, environment)` and
`environmentGrantState(owner, environment)`. Kanban Core RPC exposes these with
the `machines.` prefix. The caller supplies the project owner; every requested
machine must belong to that owner and have a previously verified device binding
in the owner's network. Sharing a machine does not confer VPN administration.

One grant uses `tag:chatai-env-<sha256(projectId + ':' + environmentId)[:24]>`
as both source and destination, with sorted, unique `tcp:<port>` permissions.
The service creates the admin-owned tag and updates bound devices through
Tailscale's device-tags API, preserving other tags. Updating membership removes
the tag from devices outside the new selection. Addition writes policy before
device tags. Removal first detaches every device carrying the environment tag,
then removes both its grant and tag-owner declaration. If detachment would leave
a device with no tags, it retains the binding's base `vpnTag(machineId)` only if
that tag already has owners in the network policy. Otherwise it returns
`vpn_untag_requires_reauth` with the device name; an operator must reauthenticate
the device or restore its base tag before retrying. Unrelated local grants and
exit-node grants survive. Unjournaled rules referencing environment tags are
rejected by `managedPolicy`, as are broad foreign internet permissions. Destinations inside the
tailnet are tags, `autogroup:member`, `autogroup:tagged` and tailnet addresses (environment machines
become tagged devices and leave `autogroup:member`). The owner's exit-node use stays as one explicit
grant whose only destination is `autogroup:internet`; allow-all (`"dst": ["*"]`) is split into
`{"src": ["*"], "dst": ["autogroup:member", "autogroup:tagged"], "ip": ["*"]}` plus that grant.

`machine_vpn_networks.state.environments[tag]` records the environment,
machines, ports, phase (`applying/applied/removing/removed/error`) and `appliedAt`.
`environmentGrantState` reads current Tailscale devices and includes
`remainingDevices` (API IDs and names still carrying the environment tag).
The bounded `operationLog` retains failure codes and sanitized API messages.
Tailscale validation/conflict responses map to `policy`, other API failures to
`network`; API credentials and their Basic-auth encoding are redacted. VPN
errors cross both internal RPC adapters as HTTP 409 with a stable code and
message rather than HTTP 500.
A generation CAS reserves the owner before remote mutations; the journal
recognizes both old and new grants if a remote operation partially succeeds.
Removal failures keep `removing`, preserve the grant journal, and can be
retried after partial success or restart. Competing writes are blocked while
removal is unresolved. Addition failures leave an error state and can be retried. A process crash during
application leaves `applying` and blocks competing writes pending operator
reconciliation; it never reports an unconfirmed grant as applied. Identical
re-adds and repeated removals verify policy and tags and require no remote writes.

Machine snapshots for machines RPC and Kanban include `vpn.addresses` and
optional `vpn.hostName` from `telemetry.vpn`. `vpnAddressOf(machineId)` reads
online telemetry, prefers a Tailscale IPv4 address, falls back to its IPv6
address, and returns no address for missing observations or errors that invalidate them; exit-node
errors (`guard`, `forwarding`, `conflict`) keep the tailnet address, since they concern the internet
route (a Mac using an exit node without the privileged guard reports `guard`). The same errors do not block
VPN transport for environment links (`VpnService.linkAddress`); other errors and
stale observations do.
Host names are informational and are never used as device identity.
A consumer must check the applied grant state and membership as well as
address availability before selecting VPN transport.

Unit and injected-RPC tests use a fake Tailscale API; they do not commission a
real tailnet. Operator commissioning still requires connected and bound nodes,
administrative policy/tag permissions and a real cross-machine connectivity
check. No credentials or network configuration are provisioned automatically.

Administrative credentials use AES-256-GCM, random nonces and user-ID associated
data. Set `VC_VPN_SECRET_KEY` to a 64-character hexadecimal key in the machines
service's secret environment. Losing this key prevents credential decryption;
keep it backed up securely. Credentials are absent from public DTOs and agent
messages. Upstream bodies and CLI errors are replaced by allowlisted error
codes; the dedicated `vpn.request` / `vpn.result` path does not use the machine
shell-command journal.

The Tailscale integration preserves unrelated local policy entries and writes
with `If-Match`. It conservatively rejects broad or ambiguous existing internet
permissions instead of silently narrowing them. Managed internet grants use
verified client addresses and `via` tags scoped to the chosen bound machine.
Gateway preparation preserves existing tags and enabled subnet routes, adds
the managed tag, approves both default routes, and reads the approval back.
Subsequent device inspections check authorization, tags and enabled routes.
External/shared Tailscale devices are excluded.

### Verification and acceptance limits

The integration runner discovers markers only in changed test files from the
feature diff (with a first-parent HEAD fallback), not across the whole checkout.
This selection and the exact-ID marker match live in
`apps/server/src/ci/integrationTests.ts`: implementation files still select the
normal gate, but only changed paths accepted as tests are passed to the marker
scan. Consequently an existing VPN test elsewhere in the checkout is invisible
to coverage accounting until that test file is part of the feature diff, and a
different or merely similar case ID does not cover the required case. The VPN
coverage files are `MachineVpn.dom.test.tsx` (TC-UI, TC-REGRESSION),
`machines/vpn/service.test.ts` (TC-API, TC-ISOLATION, TC-MIGRATION,
TC-STATE, TC-SECRETS), and agent `vpn/system.test.ts` (TC-NETWORK) plus
`vpn/firewall.test.ts` (TC-LINUX-SERVICES). The migration checks protect
the existing Tailscale state during rejected network replacement and same-network
credential renewal; they do not exercise a migration to a different VPN backend.
The default network checks cover preparation and protection-helper failures.
Linux service checks validate generated output rules, including the IPv6
management endpoint; they do not prove live inbound service availability.

Automated cases have `// @testCase` coverage markers next to the tests:
shared contract validation; server ownership, HTTP boundaries, policy conflicts
and credential encryption; agent sequencing, repeated operations, partial
failure and firewall generation; UI role/gateway/LAN selection, confirmation,
safe secret input and existing machine actions.

As of this development run, all project Macs were offline and only Prod was
online. No real-host VPN changes, packet captures, gateway sleep/failure tests,
or OS/Tailscale version measurements have been performed. Generated nft/PF
rules and mocked tests are **not** proof of leak protection, macOS Network
Extension interaction, service-channel recovery, or boot-time ordering.
The real network matrix, foreign-exit attempts outside sislexa, physical sleep
tests and reboot behavior remain acceptance work. Chromium Component QA in
`e2e/machine-vpn.e2e.test.ts` starts an isolated loopback Storybook, verifies the
keyboard-driven role/gateway/LAN flow and gateway-failure controls at a 390px
viewport, and captures desktop/mobile screenshots. Both browser cases passed;
the machine fleet's existing 31 DOM regression cases also passed.
The web application catalog includes this Component QA suite in `e2eFiles`
and maps VPN component/story changes through `browserPaths`. A uniquely owned
E2E file explicitly listed in `browserPaths` is resolved by `applicationForPath`;
other E2E files retain their existing gate selection and fallback behavior.

The September 13 checks below predate extraction. Current protocol and client
checks run in the Agent/Desktop repositories; Core gates consume their published
artifacts and retain public integration coverage.

Final development verification on 2026-09-13: `npm run gate:fast` completed
with exit code 0. Agent tests passed in 17 files (the opt-in network file was
skipped), server tests in 179 files (5 existing skipped files), shared tests in
106 files, and UI tests in 153 files. Selected consumer checks, Storybook and
production builds passed. Chromium passed both VPN Component QA tests and both
release-center regression tests. The real-host `TC-NETWORK` and gateway
sleep/failure acceptance checks remain unexecuted; mock and browser results do
not substitute for them.

This implementation must not be described as production-verified VPN protection.

CHAT-466 regression follow-up (2026-09-14): expired observations cannot complete
an apply operation or establish client readiness in `VpnService`.
Targeted tests passed for both stale apply outcomes (client/off), stale readiness,
offline/expired UI observations, changed gateway ownership, and rejection of
replacement of an active legacy network without agent or policy mutations.
The new markers identify partial regression coverage, not full acceptance:
`TC-NETWORK` in `system.test.ts` checks preparation failures on Linux/macOS and
the existing Windows rejection; `TC-LINUX-SERVICES` in `firewall.test.ts` checks
the narrow management endpoint and DNS restrictions only; `TC-MIGRATION` in
`service.test.ts` checks the active-tailnet replacement conflict only.
These tests do not exercise WireGuard, three simultaneous clients, inbound
published-service replies, installer updates, or migration/rollback. Those
mandatory scenarios remain unverified and must not be marked passed based on
marker discovery or this mocked suite. The current system and UI still support
only Linux/macOS through Tailscale; Windows remains unsupported.
The existing Chromium flow now uses `selectOption` for the native mode menu and
keyboard Enter for both apply and confirmation. Native select keyboard input
left the value at `off` in headless macOS Chromium; both browser cases passed
after this adjustment. Keyboard navigation inside the native menu itself is
not verified by this browser test.
The final `npm run gate:fast` rerun completed with exit code 0 on 2026-09-14,
including the selected agent/server/UI/web checks, builds, and browser suites.
The opt-in real-host network suite remained skipped.

## Токены агентов: срок, отзыв, привязка к IP

Колонки `agents.token_expires_at`, `token_issued_at`, `last_ip`, `pin_ip` (миграция `ALTER TABLE` в `database.ts`).
`POST /api/agents/:id/token {ttlDays?}` перевыпускает токен со сроком (UI шлёт `AGENT_TOKEN_DEFAULT_TTL_DAYS` = 90;
без тела — бессрочный, как раньше; старые токены с `NULL` не истекают), `DELETE /api/agents/:id/token` — отзыв
(`db.revokeAgentToken`: случайный хэш + «уже истёк», `registry.disconnect`), `POST /api/agents/:id/pin-ip {pin}` —
привязка к `last_ip`; админ отзывает чужой токен `POST /api/admin/machines/:id/token/revoke`. `wsAgent.ts` получает
IP подключения (`x-forwarded-for` → `remoteAddress`) из `server.ts`, при `agent.register` отказывает истёкшему токену и,
если `pin_ip`, — другому IP; успешный вход пишет `last_ip`. Все исходы — в `security_events` владельца:
`agent_connected`, `agent_rejected`, `agent_token_rotated`, `agent_token_revoked` (подписи в `UsersAdmin`, вкладка
«Безопасность»). В таблице машин: «токен до дд.мм.гггг»/«токен истёк», «✕ токен», чекбокс «IP …».
Тесты — `wsAgent.test.ts`, `rest.test.ts › токены агентов`.

## Установка и обновление агента (одна команда на ОС)

Установщики генерируются сервером и публичны (curl с машины идёт до всякого логина):
`install-android.sh`, `install-windows.cmd` (+ `install-windows.ps1` wrapper), `install-linux.sh`, `install-macos.sh`
(`@sislexa/agent/installers`). Готовую строку собирает `installCommand`
в `packages/shared/src/agentInstall.ts` — **единственный** источник команд для UI.

Все четыре скрипта делают одно и то же и **идемпотентны**: проверяют Node 22+
(нет — ставят портативный в каталог агента, без sudo/админа), качают свежий
`voicechat-agent.cjs`, проверяют его `node --check`, гасят старый процесс, кладут
новый и стартуют с автозапуском (systemd --user / launchd / реестр HKCU /
Termux:Boot). Поэтому **отдельной «команды обновления» нет** — это та же команда,
и UI показывает её же, когда агент устарел.

Linux/macOS wrapper `run.sh` фиксирует PATH установщика, предваряя его каталогом
фактически выбранного `NODE_BIN`. Это обязательно для `systemd --user` и launchd:
они не читают shell-init NVM/Homebrew, поэтому агент мог запускаться абсолютным
путём к Node, но дочерние команды release/CI падали с `npm: not found`. Тест
`unixInstall.test.ts` закрепляет наличие PATH до запуска агента.

Linux сохраняет прежнюю политику portable Node.js: выбирает первую запись
`https://nodejs.org/dist/index.json`. macOS вместо этого выбирает первую по
актуальности запись линии v22, даже если индекс начинается с v26. Оба конвейера
через `awk` запоминают нужное совпадение, но дочитывают вход до EOF: при
`set -euo pipefail` нельзя использовать `head -1`, потому что раннее закрытие pipe
заставляет `curl` завершиться с кодом 23 (`Failure writing output to destination`).

Системный и сохранённый portable Node принимаются только после реального
`node --version`: нужен нулевой exit code, строгий вывод `vX.Y.Z` и major 22+;
stderr (включая ошибки `dyld`) остаётся видимым. Неработающий portable Node внутри
`$AGENT_DIR/node` автоматически заменяется, но старый каталог удаляется лишь после
распаковки и успешной проверки кандидата в `$AGENT_DIR/node.tmp`. Ошибка выбора,
скачивания, распаковки или проверки на macOS останавливает установщик до npm и
показывает версию macOS, архитектуру, выбранный релиз и причину. Исполняемые тесты
в `apps/server/src/agents/installSyntax.test.ts` закрепляют обе политики выбора,
полное чтение потока, переиспользование системного Node, восстановление после dyld
и отказ для невалидного или слишком старого скачанного бинарника.

**Android/Termux дополнительно готовит нативную сборку npm-модулей.**
Установщик `apps/server/src/agents/androidInstall.ts` ставит `clang`, `make`,
`python` и `pkg-config`, экспортирует Android prefix для `node-gyp`, затем в
одноразовом каталоге устанавливает `better-sqlite3@11.10.0` и проверяет его
реальной операцией с in-memory БД; при неуспехе установка останавливается до
замены агента.

Android-установщик best-effort ставит CLI-пакет `termux-api` и подсказывает также
установить приложение Termux:API, если команды недоступны. `run.sh` больше не
берёт wake lock сам: владельцем ресурса является процесс агента, поэтому штатная
остановка и самообновление выполняют парный unlock. Уже установленный спящий агент
получит это поведение после однократного ручного пробуждения и обновления обычной
командой или кнопкой. При обновлении старый процесс освобождает wake lock до того,
как новый процесс проходит single-instance lock и сразу запрашивает собственный.

**Перезапуск — последнее действие установщика, и это не стилистика.** Установщик
часто запускает сам агент (кнопка «обновить»), поэтому его смерть уносит установщик
с собой: на systemd агент живёт в cgroup своего сервиса, а `systemctl stop` гасит
весь cgroup — `setsid` меняет сессию, но не cgroup. Симптом был именно такой: лог
обновления обрывался на строке «Останавливаю старый агент», файлы не подменялись,
машина оставалась на прежней версии. Поэтому порядок: скачать → проверить → найти
строку подключения → **подменить все файлы** → зарегистрировать автозапуск →
и только потом перезапуск, после которого код уже не выполняется. Сам перезапуск
поручается супервизору (`systemctl --user restart`, `launchctl kickstart -k`) — он
доведёт дело до конца, даже если установщик погибнет. Без супервизора (Termux)
переключение делает отдельный отвязанный `vc-switch.sh`, чьё имя намеренно НЕ
совпадает с шаблоном `pkill`, иначе он погасил бы сам себя.

**Старый агент нужно не просто «попросить» умереть, а проверить, что он умер.**
Процесс наследует расположение сигнала от родителя: обёртки вида `setsid nohup …`
оставляют SIGTERM в SIG_IGN, и агент без собственного обработчика его игнорирует.
Раньше установщик делал один `pkill`, считал дело сделанным и поднимал ВТОРОЙ агент
с тем же токеном — соединения вытесняли друг друга по кругу, машина «мигала», а в
списке выглядела онлайн. Теперь: цикл `pkill` с проверкой `pgrep`, затем `pkill -9`,
и если процесс всё равно жив — установщик прерывается, а не плодит второй. Со
стороны агента с 0.7.0 стоит явный обработчик SIGTERM/SIGINT
(`apps/agent/src/shutdown.ts`) — он же делает расположение сигнала «обрабатывается».

Скачанный бандл проверяется `node --check` **под именем, оканчивающимся на `.cjs`**
(`voicechat-agent.new.cjs`). Это не косметика: node выбирает модульную систему по
расширению, и на `voicechat-agent.cjs.new` падает с `ERR_UNKNOWN_FILE_EXTENSION` —
установщик считал бы любой свежий бандл битым и отменял обновление. Ловится тестом
`installSyntax.test.ts`, который реально запускает `node --check`.

Ключевая тонкость: строка подключения ищется в три шага — аргумент → сохранённый
файл → **командная строка живого агента** (`/proc/<pid>/cmdline`, на macOS `ps`,
на Windows `Win32_Process.CommandLine`). Третий шаг нужен, потому что машина могла
быть поставлена вручную или в другой каталог: без него переустановка убила бы
агента и осталась без токена. Ищем строку ДО остановки процесса — иначе брать
её уже негде.

Адрес в команде обязан быть достижим **с машины**, а не из браузера: базу берут из
`Host` запроса, и на dev-машине это `localhost` — такая команда уходит в саму машину,
`curl` молча ничего не находит, и обновление «проходит» без эффекта (ловили вживую).
Роут обновления это проверяет: локальную базу заменяет на `VC_PUBLIC_URL`, а если её
нет — отвечает 409 с объяснением вместо тихой пустышки.

Core compares the connected version with `servedAgent().version` before updating.
Equal or newer agents return `alreadyCurrent: true` without sending an update
command or rewriting the bundle and its backup. For 0.30.0+ the owner and admin
POST use `agent.update` with the served SHA-256 over the current agent WebSocket,
subject to network and write policy.

The registry starts an in-memory `updateStatus` snapshot with target version and
an empty phase list. It accepts `agent.updateProgress` from the registered socket
for `download`, `verified`, `new_started`, `new_online`, `old_stopped`,
`rolled_back` and `error`, keeps distinct phases in receipt order, and preserves
the failure message when a later rollback has no explanation. Socket replacement
does not clear the attempt. Only an observed `old_stopped` marks the handoff as
fully applied; an `applied` result or the new version being online does not prove
that the old worker exited.

`POST /api/agents/:id/uninstall` (owner only, agent 0.35.0+) removes the program from the
machine and then the record. `registry.uninstallAgent` sends `agent.uninstall` and waits 60 s for
`agent.uninstallResult`. A refusal, an old or offline agent (409) or a lost answer (504) keeps the
record. `files_failed` still deletes it: autostart is gone and the agent has exited. The answer lists
`kept` and `adminRequired` paths; `DELETE /api/agents/:id` still removes only the record.

The owner can poll `GET /api/agents/:id/update` for `{ updateStatus }` (null
before any attempt or report). The POST response includes the initial snapshot,
and machine lists plus the live agents feed carry the same status for UI consumers.
Agent 0.30.0 emits only the legacy `agent.updateResult` outcome, so detailed phase
rows remain unavailable until the worker supports `agent.updateProgress`; rollback
and failure reasons still come from the result message.

For older agents the POST falls back to the detached installer.

Установщик запускается на машине через `exec`,
завернув в `setsid nohup` (unix; на macOS `setsid` нет — там новую сессию открывает
`perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV'`, `detachedUnixUpdate`) или `Start-Process` (Windows) —
установщик должен пережить смерть агента, который его запустил. До этого кнопка «обновить» на
macOS молча не работала: в `~/voicechat-update.log` было `command not found: setsid`. Токен при этом не передаётся.
**Гейт политики применяется** (и на сервере, и на агенте), а обновление качает файл
и пишет на диск: машине с запретом сети/записи кнопка не сработает, ответ 502 с
подсказкой. Обновить такую машину можно вручную скопированной командой.

## Метрики машин (админка и Prometheus)

`db.machines.machineStatsRows(now)` агрегирует `machine_commands` (всего, за 24 ч, ошибок = ненулевой код/таймаут/отказ,
средняя длительность, последняя команда) и `machine_events` (тревоги watchdog и суммарный простой за 30 дней);
`routes/admin.ts` дополняет их живыми online/версией/телеметрией реестра → `AdminMachineStats`
(`GET /api/admin/machines/stats`, мост `admin:machineStats`, стор `adminMachineStats`, секция «Машины» на дашборде
`UsersAdmin`, когда пользователь не выбран). `GET /api/admin/machines/metrics` (`agents/metrics.ts:formatMachineMetrics`)
отдаёт Prometheus-текст: `voicechat_machines[_online]`, per-machine `voicechat_machine_online`, `…_commands_total`,
`…_commands_24h`, `…_command_errors_24h`, `…_command_avg_duration_ms_24h`, `…_offline_events_30d`, `…_offline_ms_30d`,
`…_cpu_load_pct`, `…_mem_used_ratio`, `…_disk_free_bytes` с метками `machine`, `machine_id`, `owner`. Онлайн-время
как непрерывный счётчик не хранится — его заменяют тревоги/простой watchdog; объём переданных файлов не считается,
потому что fs-операции (upload/copy/write) в журнал команд не попадают. Тесты — `agents/metrics.test.ts`,
`rest.test.ts › метрики машин`.

## Обновление агентов из админки

`routes/agents.ts:updateAgentOnMachine(registry, id, req)` — общая функция обновления (detached-установщик через
`exec`, адрес сервера из `x-forwarded-*`/`VC_PUBLIC_URL`); ею пользуются роут владельца `/api/agents/:id/update`
и админский `POST /api/admin/machines/:id/update` (`requireAdmin`, 404 для неизвестной машины). Админка
(`packages/admin-app/src/AgentFleetUpdate.tsx`, внутри вкладки «Машины пользователя» в `UsersAdmin`) показывает все
машины всех пользователей с версиями (`AdminUserInfo.agents[].version` — только у online) и ведёт канареечное
обновление: «Канарейка: обновить одну» берёт первую устаревшую машину в сети, пока она не вернётся с
`AGENT_VERSION` компонент раз в 5 с дёргает `onRefresh` (список пользователей), затем открывает «обновить остальные (N)».
Есть и построчная кнопка. Транспорт — через пропсы `latestAgentVersion`/`onUpdateMachine` из `App.tsx`
(`admin:updateMachine`), как требует граница admin-app. Тесты — `AgentFleetUpdate.dom.test.tsx`.

## Версии и гейтинг возможностей

`GET /api/agents/version` sends `Cache-Control: no-store` so update checks do not
reuse a cached version response. Its JSON body remains `{ version }`.

`@sislexa/agent-contracts` owns `AGENT_VERSION`, reported by the companion and
served publicly by Core at `/api/agents/version`. The pinned release is 0.21.0 (environment links: `tunnel.listen` host/port, `tunnel.pause`/`tunnel.resume`, capability `environment-link`);
agent-contracts 1.1.0 is forced for the owner archives that still declare an exact `1.0.0` peer
(`chat-app`, `chat-ui`, Make, Web Reader) by the root `overrides` entry `$@sislexa/agent-contracts`;
without it a clean `npm ci` tries the public registry and fails with E404;
its existing 0.19.x wire protocol remains compatible. Feature minimum versions
remain explicit, so releasing Core does not require upgrading every installed agent.

`TOOL_MIN_VERSION` задаёт минимальную версию агента для инструмента: `exec` 0.1.0,
`fs` 0.2.0 (проводник), `fs-safe-delete` 0.12.0, `fs-trash` 0.15.0, `pty` 0.3.0 (терминал);
телеметрия появилась в 0.4.0. Старый агент → инструмент не выполняется, UI просит
обновиться. **Добавил возможность агента — бампни `AGENT_VERSION` и допиши
`TOOL_MIN_VERSION`**, иначе сервер разрешит вызов агенту, который его не умеет.

## Ожидание возврата офлайн-машины

`AgentRegistry` создаётся с `offlineGraceMs` (`config.agentOfflineGraceMs` ← `VC_AGENT_OFFLINE_GRACE_MS`,
по умолчанию 15 с; под vitest — 0, поэтому тесты «не в сети → 400» отвечают мгновенно). Если машина
офлайн, `exec` и все `runFs`-операции не падают сразу, а ждут `waitForOnline(agentId)` — `register`
будит ожидающих; по таймауту ошибка «Машина не в сети (ждали N с)». Тем же ждут
`resolveManagedChatStorage` (`deps.waitOnline`) и перенос картинок хода (`deps.agents.waitOnline`),
так что короткий обрыв агента (рестарт, смена сети) больше не превращается в «Не удалось сохранить».
PTY и preview-туннели не ждут — там обрыв виден пользователю сразу. В журнале команд `durationMs`
включает время ожидания.

## Local stands in chat

Use `machine_stands` with an accessible machine name or ID. The agent scans
`~/.sislexa/dev` and `~/.sislexa/stands/*/mode.json` through a POSIX shell and Node.
It checks Core and UI on loopback and inspects Git checkouts, including roots
from `run/*.source.json`. Select a stand by name, folder or UI port with
`stand_attach`. Each agent call checks machine access in the current project
and online status. The binding persists until replaced or cleared with
`stand_detach`. See [permissions](data-auth.md#machine-stand-access) and
[operations](server-internals.md#machine-stands-in-chat).

## Машина проекта vs личная: уровень доступа участников

Личная машина принадлежит владельцу (`agents.user_id`), проектная — та же машина, предоставленная проекту
(`machine_project_shares.shared = 1`; `linkMachine` в настройках проекта делает это с уровнем `full`). Уровень
хранится в `machine_project_shares.access` (`'full' | 'read'`, machines-roadmap п.18) и меняется владельцем машины
через `PUT /api/projects/:id/machines/:agentId/share {shared, access}` (мост `projects:setMachineShareAccess`).
Права считает `db.machines.machineAccess(userId, agentId, projectId)` → `'owner' | 'full' | 'read' | null`, удобная обёртка —
`db.canWriteAgent`. Сервер запрещает мутации при `read`: `POST /api/agents/:id/exec`, `POST /api/agents/exec-batch`
(машина уходит в `skipped` с «Только чтение»), запись/удаление/корзина/переименование/mkdir в проводнике,
`fs/copy-to` (проверяется цель) и `pty.start` в `session.ts` — тексты вида «Машина предоставлена проекту только для
чтения…». Чтение (`fs`, `fs/file`, скачивание) остаётся доступным. `AgentInfo` в списках несёт `ownership`
(`personal` | `project`) и `access`, поэтому UI сам знает, что можно: `FileExplorer` отключает правку/удаление и
объясняет причину, `MachineConsole` блокирует ввод с подсказкой, в настройках машин проекта у своей машины появляется
селект «полный / только чтение», у чужой — пометка «только чтение». Аудит `machine_project_share_audit` пишется
только на смену флага shared, смена уровня меняет строку share без записи в аудит. Роль `developer` не может звать
роуты проекта (`project:settings`), поэтому делиться машиной и менять уровень может владелец с правом на настройки
проекта (обычно admin). Тесты — `rest.test.ts › доступ участников к машине проекта`, dom-тесты проводника, консоли и
настроек машин.

Release-каталог не вводит отдельную политику видимости машин: `releaseMachineCatalog` (`apps/server/src/releases/targets.ts`) получает кандидатов тем же `listUsableAgents(userId, projectId)`, который обслуживает общий каталог CHAT-177, и уточняет уровень через `machineAccess`. Для подготовки релиза `read` недостаточно; при принятии запроса сервер дополнительно вызывает `canWriteAgent`. Последний release-выбор хранится отдельно в `user_project_release_machines` по `(username, project_id)` и не участвует в `user_project_machine_defaults`, `execTarget` и разрешении машины чата.

## Групповая команда

`POST /api/agents/exec-batch {machineIds, command}` (+`?projectId=` для политики проекта) выполняет одну команду
на нескольких машинах пользователя параллельно (`Promise.all` поверх `registry.exec`, `source: 'console'`, так что
каждая попадает в журнал команд). Гейт команд (п.10) проверяется один раз на весь запуск — отказ даёт 403 и ни одна
команда не стартует. Дубликаты id отбрасываются, лимит — `BATCH_MAX_MACHINES` (50), вывод каждой машины режется до
`BATCH_OUTPUT_LIMIT` (4000 символов). Ответ `BatchExecResult`: `items[]` (`ran`, `exitCode`, `timedOut`, `output`,
`error`, `durationMs`) и `totals {requested, ok, failed, skipped}` — `skipped` это офлайн/чужие/отказавшие до запуска
машины. UI — блок «Групповая команда» на странице «Машины» (`MachineBatchCommand`, виден при 2+ машинах): чекбоксы
online-машин, «Выбрать все», поле команды, сводная таблица с раскрытием вывода построчно. Тесты —
`MachineBatchCommand.dom.test.tsx`, `rest.test.ts › групповая команда`.

## Журнал команд машины

The UI combines command-text search, source and result filters (success, error, or duration at least 30 seconds). TXT export uses exactly the currently visible records in their displayed order. CSV remains available and uses the same filtered rows. Empty exports are disabled; TXT export failures are visible.

Всё, что проходит через `AgentRegistry.exec`, попадает в `machine_commands` (`db.addMachineCommand`,
по 5000 последних записей на машину): `registry.exec(agentId, command, timeoutMs, signal, meta)` принимает
`ExecMeta {source: 'console'|'chat'|'system', userId?, conversationId?}` и после завершения (в том числе отказа
политикой или «не в сети») вызывает подписчиков `onCommand` — модуль `apps/server/src/machines/module.ts` пишет запись, подставляя
владельца машины, если `userId` не передан. Консоль (`POST /api/agents/:id/exec`) даёт `source: console`,
MCP-инструменты `remoteBashMcp.ts` — `chat` с `conversationId` из `&conv=` в MCP-URL (`turns.ts`), остальные
вызовы (обновление агента, релиз KB, health превью) — `system`. Стриминговый `execStream` PTY в журнал не пишет.

**Долгие команды** (`config.longCommandMs` ← `VC_LONG_COMMAND_MS`, по умолчанию 10 с): тот же `onCommand`-подписчик
в `apps/server/src/machines/module.ts` для команд `console`/`chat` дольше порога публикует владельцу WS-сообщение
`machine.command` (`MachineCommandEvent`) через пользовательский frame hub. Для команды из чата полный вывод
(`output` в payload `onCommand`, в БД — только выдержка) пишется на машину чата в
`<chatRoot>/artifacts/commands/<ГГГГММДД-ЧЧММСС>__<slug>.log` с шапкой `$ команда / # exit …`, и событие несёт
`logPath`. UI (`App.tsx`, `realtime.onMachineCommand`) всегда сохраняет событие в истории колокольчика с
`source: machine`, а показ тоста и системного уведомления фильтрует серверно сохраняемыми
`machineCommandNotices`, `machineCommandNoticeSeconds` и `machineCommandSystemNotifications` (контракт и UI —
в [ui.md](ui.md)). Действие остаётся «Журнал» (страница машин) или «Открыть лог» (проводник на файле). Системное уведомление создаётся только
для разрешённого режимом события, во вкладке в фоне, при включённой настройке и уже выданном разрешении браузера;
само разрешение не запрашивается. Тест серверного журнала и полного лога — `commandNotify.test.ts`.

Чтение: `GET /api/agents/:id/commands?limit&q&source[&format=csv]` (`canUseAgent`), мост `agents:commands`.
UI — кнопка «Журнал» в строке машины на странице «Машины» (`MachineCommandLog.tsx`): поиск по подстроке,
фильтр источника, клик по строке раскрывает первые 500 символов вывода/ошибку, «↗ чат» ведёт в разговор,
«Экспорт CSV» собирает файл на клиенте из загруженных записей (`commandsToCsv`).

## Политика команд

### Слои поверх политики машины (machines-roadmap п.10)

`packages/shared/src/commandPolicy.ts`: `ProjectCommandPolicy {denyPatterns, allowPatterns, confirmDangerous}`
(колонка `projects.command_policy`, JSON; редактор — fieldset «Команды на машинах проекта» в `ProjectSettings`,
PATCH `/api/projects/:id {commandPolicy}`), `RoleCommandPolicies` (app_config `commandPolicy.roles`,
`GET/PUT /api/admin/command-policy`, редактор «Команды по ролям» на дашборде админа), `DANGEROUS_COMMAND_PATTERNS`
и `isDangerousCommand` (rm -rf, force-push, reset --hard, DROP/TRUNCATE, mkfs/dd, shutdown, chmod 777, fork bomb,
удаление контейнеров). `evaluateCommandLayers` проверяет слои по очереди: любой deny — отказ, каждый непустой allow
обязан пропустить; политика машины остаётся последним слоем в `registry.exec`. Сервер собирает всё в
`agents/commandGate.ts` (`createCommandGate({projectPolicy, rolePolicies, userRole})`): консольный `POST /api/agents/:id/exec`
отвечает 403 «Запрещено: …политикой проекта/роли», MCP-инструмент `bash` возвращает `isError` с текстом
`commandGateMessage`. Опасные команды из чата при `confirmDangerous` (по умолчанию включено, даже без проекта) отклоняются
с инструкцией модели: объяснить пользователю, дождаться согласия и повторить вызов с `confirm: true` (новый параметр
схемы `bash`); в консоли подтверждение не требуется — пользователь сам за клавиатурой. PTY-терминал этими слоями не
ограничивается (там доверенный shell + собственные ограничения п.12). Тесты — `commandPolicy.test.ts`, `commandGate.test.ts`,
`rest.test.ts › политика команд проекта и роли`.


`AgentPolicy` (`agentProtocol.ts`): `allowedDirs`, `allowNetwork`, `allowWrite`,
`denyPatterns`, `allowPatterns`, `skills`. Проверка — чистая функция
`evaluateAgentCommand(policy, command)`: сначала белый список (если непуст), потом
чёрный, потом эвристики сети (`curl|wget|ssh|…`) и записи (`rm|mv|dd|>|>>|…`),
потом абсолютные пути вне разрешённых каталогов.

**Это best-effort гейт, а не песочница** — так и написано в коде. Не полагайся на
него как на границу безопасности и не усложняй регулярки в надежде «закрыть всё»:
защита строится на том, что машину подключает сам пользователь своим токеном.
Дефолт (`DEFAULT_AGENT_POLICY`) разрешает всё; политика хранится в `agents.policy`.

**Правится она в одном месте на web-UI** — в разделе «Машины»: `allowNetwork` и
`allowWrite` быстрыми чекбоксами прямо в строке, а `allowedDirs`, `denyPatterns`,
`allowPatterns` и `skills` — в редакторе `AgentCard.tsx`, который раскрывается
стрелкой «▸» в столбце «Машина». Своего черновика и кнопки «Сохранить» у редактора
нет: каждая правка сразу уходит `onSetPolicy` (как чекбоксы рядом). Черновик тут и
был причиной бага — он расходился с теми же чекбоксами строки, и сохранение
возвращало снятое разрешение обратно. Второй редактор — в трей-приложении
(`apps/agent-tray`), это отдельный код.

Однострочный `exec` — request/response через REST `/api/agents/:id/exec` →
`registry.exec`, с гейтом политики, таймаутом и капом вывода 200 КБ (вывод уходит
в контекст модели, поэтому кап обязателен). Именно этот путь использует MCP-тул
`bash` (см. `llm.md`). Таймаут тула — 120 с по умолчанию, до 300 с через
`timeout_ms`; про это сказано и в описании аргумента, и в системном промпте, иначе
модель режет себе длинные прогоны (`npm test` пакета UI идёт ~4 минуты).

In laboratory rehearsals, remote mutations such as `edit`, `write` and file transfers
return simulated success on every agent. The bridge advertises `write` for rehearsals
and conversations with lab effects. The lab gateway handles private sandbox
writes. The registration itself does not dispatch a write to the agent.
Both shell tools require the selected and requested agent to match an explicit
non-production variant target.
The model may name that machine by id or by its exact name; the call is pinned to the
selected agent either way. Lab file tools see only the sandbox, and their refusal on an
explicit machine points to `bash`.

Without a working directory (`cwd` missing from the bridge URL) `read` and `grep` accept
an absolute path on the selected machine: read-only `bash` could already read it, while
plan stages are told to read files with `read`. Relative paths, `..`, `edit` and
conversation-scoped Make bridges are still rejected.

In isolated laboratory runs, `lab/effects.ts` routes remote `read`, `grep`,
`write` and `edit` to the run sandbox. Stage replay removes the remote grant.
Only ordinary lab runs with an explicit target can forward `bash` or
`operator_machine_exec` to that machine. Rehearsals cannot forward those
commands. The remote bridge registers `write` for lab and rehearsal contexts.
Tool descriptions can come from versioned `builtin.tool.remote.*` entries.

Remote-MCP кроме `bash` предоставляет модели специализированные файловые
инструменты, привязанные к `cwd` хода:

- `read` читает файл через `fs.read`, но возвращает только окно строк с
  номерами (по умолчанию 400) и итогом «показаны строки A–B из N»;
- `grep` запускает системный `grep -rn --binary-files=without-match` (наличие
  `rg` не требуется), ограничивает число совпадений и длину каждой строки;
- `edit` через `fs.read`/`fs.write` делает точную замену: ноль совпадений и
  неоднозначная одиночная замена являются ошибками, `replaceAll` надо включить
  явно;
- `image` читает JPEG/PNG/WebP/GIF через `fs.read`, но возвращает байты MCP-блоком
  `ImageContent`, а не текстом. Поэтому модель может визуально прочитать файл и
  передать тот же типизированный результат image-инструменту без повторного
  вложения, публичного хранилища и появления base64 в shell-логе или текстовом
  ответе. Относительное имя разрешается в порядке: вложения текущего хода (контекст
  по короткоживущему токену) → `cwd` хода/чата → папка проекта на выбранной машине;
  явно указанный абсолютный путь проверяется последним. Совпавшее вложение имеет
  приоритет над одноимённым проектным файлом. Отсутствие файла и найденный, но
  неподдерживаемый MIME возвращаются как разные ошибки. Резолвер, проверка сигнатур
  и `RemoteFileBroker` находятся в `apps/server/src/mcp/remoteBashMcp.ts`; регистрацию
  контекста вложений на время хода и его обязательное снятие делает
  `apps/server/src/turns.ts`.

**Ответы инструментов капнуты, и обрезка помечена.** Кап `exec` в 200 КБ спасал
процесс, а не деньги: цена хода — это размер контекста, умноженный на число
запросов к API, и один толстый ответ оплачивается столько раз, сколько запросов
осталось до конца хода (замер CHAT-70: единственный ответ `bash` на 425 тысяч
символов при среднем контексте 125k токенов на запрос). Поэтому мост режет ответы
сам: `bash` — голова 25% и хвост 75% с меткой `⟦обрезано: …⟧` (хвост важнее: в нём
причина падения и код выхода), `read` — окно по строкам И по символам, `grep` — по
числу совпадений и по объёму, обрезая по границе совпадения. Метка обязательна:
молча урезанный вывод модель читает как полный, поэтому в ней есть числа
(«из N символов показаны первые A и последние B») и подсказка, чем дочитать
точечно. Значения — настройки `ci_settings` (UI «Глобальные настройки CI»),
приводятся `ciToolOutputLimits` в `packages/shared/src/ci.ts`: ноль, минус и NaN
превращаются в дефолт, мелкое — в минимум, поэтому ход из-за настройки не падает.
Лимиты снимаются на КАЖДЫЙ вызов (эндпоинт stateless), их видно в описаниях
инструментов и в `.max()` схемы `read`/`grep` — модель узнаёт о лимите до вызова,
а не после. Тем же лимитом `bash` режется вывод команд справочника
(`mcp__ci__run_command`, `npm ci`): в ленте вложенного шага лог остаётся полным.

`read`/`grep`/`edit` принимают относительный путь от `cwd` и абсолютный путь
внутри `cwd`; сегменты `..` и выход наружу отклоняются сервером. `image` отдельно
может проверить явно названный абсолютный путь: окончательную границу чтения всё
равно применяет файловая политика агента (`allowedDirs`). Ошибки офлайна и
устаревшей версии приходят из тех же `registry.exec/runFs`, что и у `bash`.
В read-only фазе плана доступны `read`, `image` и `grep`, а `edit` запрещён.

Созданные image-инструментом файлы модель объявляет блоком ```image. Для managed-разговора `TurnManager` через `resolveManagedChatStorage` заново проверяет актуальную `chat_storage_bindings`, владение и online-состояние машины, регистрацию storage и его marker, после чего `relocateImagesToMachine` сохраняет копию в `<chatRoot>/.generated`. В image-блок попадают абсолютный машинный путь и `agentId` машины из binding. Если проверка или запись managed storage не прошла, ход возвращает диагностику без отката в legacy `.generated_images`; этот каталог остаётся только совместимым режимом для непривязанного разговора. Источники правил — `apps/server/src/uploads.ts`, `apps/server/src/turns.ts` и `apps/server/src/imageRelocate.ts`.

Директивы промпта оказалось мало: после починки allow-list правки переехали на
`edit` полностью, а чтения — наполовину (CHAT-70: `read` 41 раз против 61 чтения
файла командой). Поэтому у `bash` есть гейт `mcp/bashFileRead.ts`: команда, у
которой **нет другого смысла**, кроме как прочитать файл внутри `cwd`
(`cat FILE`, `sed -n 'A,Bp' FILE`, `head`/`tail` по файлу, включая цепочки таких
чтений через `&&`/`;` с нейтральными `cd` и `echo`), отклоняется до `exec`, а в
ответ приходит готовый вызов `read {"path":…,"offset":…,"limit":…}` — отказ
должен быть действием, а не нотацией. Гейт молчит везде, где чтение — часть
работы: пайплайн, фоновый `&`, редирект, подстановка, glob, тильда, `grep -r`,
`sed -i`, `tail -f`, счёт в байтах, файл вне рабочей директории (там `read`
и не сработал бы). Любая непонятная команда пропускается: ложный запрет дороже
дыры — модель начнёт обходить его окольными путями. Гейт работает и в фазе
плана, и в fix-loop, потому что живёт в самом инструменте `bash`.

## CLI folder mode

**Как ограничены файловые инструменты чата в режиме папки CLI?** При
`cliFolder: true` инструменты `read`, `edit`, `grep` и `image` работают с файлами
только на машине `execTarget` в пределах сохранённого `workdir`. Команды
`bash` подчиняются прежним правилам машины и могут сменить каталог.
В остальных чатах правила доступа к файлам не изменились.

[PATCH /api/conversations/:id](protocol.md#cli-folder-setting) сохраняет
булевый флаг в `conversations.cli_folder` (по умолчанию 0). PATCH и GET
возвращают `cliFolder` в объекте беседы. Пока режим включён, `routes/rest.ts`
при каждом PATCH проверяет итоговые настройки с учётом сохранённых полей.
Нужны явный ID машины, доступной по `canUseAgent` в проекте беседы, и
абсолютный `workdir` без NUL и сегментов `..`. Можно изменить один `workdir`
или выключить режим через `cliFolder: false`, сохранив машину и каталог.

В `apps/server/src/mcp/remoteBashMcp.ts` мост по параметру `conv` запрашивает
`ChatRepo.cliFolderForConversation` при каждом запросе. Core отклоняет другую
машину и проверяет путь относительно сохранённого корня. Ни `cwd` хода,
ни дополнительные каталоги проекта не расширяют доступ. Для `image` остаётся
поиск во вложениях чата, а поиск на машине пропускает резервный каталог проекта.

**Проверка ссылок.** Через `registry.exec` агент запускает Node.js на машине
(`apps/server/src/mcp/cliFolder.ts`, таймаут 120 с). Валидатор проверяет, что
корень существует и является каталогом, и получает через `realpath` корень
и ближайшую существующую часть пути. Затем он добавляет недостающие компоненты
и проверяет, что цель осталась внутри корня. Поэтому можно создать новый файл
или открыть ссылку на файл внутри папки. Битая ссылка или выход наружу дают
ошибку. Core повторно проверяет абсолютные нормализованные пути и передаёт
канонический путь цели в файловую операцию. Проверка и операция выполняются
отдельно. При обходе дерева `grep` получает от `find -P -type f` только обычные
файлы и пропускает вложенные символические ссылки.

Для `GET /api/conversations/:id/agents-chain` обработчик `routes/rest.ts`
проверяет только `workdir/AGENTS.md`, без родительских каталогов.
В `server.ts` чтение проходит через тот же `cliFilePath`.

## Выбор машины для чата

Machine selection, project machine lookup and project copy synchronization
share the chat preparation deadline. If the deadline expires, Core reports the
stage in `claude.error` and stops waiting. A late synchronization result cannot
launch that turn.

Assistant configuration is applied before machine resolution in `turns.ts`.
Chat mode disables execution and does not resolve a machine. Workspace-family
modes retain the rules below; required context and disabled MCP items determine
which tools and instructions reach the runner. Changing assistant mode or an
effective context toggle clears the saved engine session and context usage in
`db/repos/chat.ts`, preventing resume with stale tools. REST rejects Make and
Console modes on conversations of another kind and rejects disabling inherited
Required items. Context snapshot IPC accepts mode and disabled-context previews.

The area review since `f82b55f09` also covers removal of Kanban workflow
mutators from Core repositories and migration of fixture writers into
`apps/server/src/test/seed.ts` (including environment link fixtures).
These removals do not change the machine registry protocol. The chat usage
query now accepts an optional project filter while retaining its user filter.
Make browser routing in `turns.ts` prefers the selected embedded stand;
a separate stand window retains its bound Reader session.

Make conversations are an explicit exception to default-machine inheritance:
only a saved `execTarget` grants machine access, and only its saved `workdir`
is exposed. The remote MCP `make=1` scope has no other-machine selector.
Its bash tool supports only directory inspection (`pwd`, `ls`); file operations
reject outside paths, symlinks and Git metadata through fixed agent-side
validation. Make project writes use the raw Make API, never a machine checkout.
Attachment images remain available by upload ID without any machine.
See [Make tools](llm.md#make-инструменты-mcp-make) for transfer capability gating.


Страница настроек разговора хранит отдельно для каждого чата цель
`conversations.exec_target`, рабочий каталог `workdir` и JSON-список включённых
навыков `skill_names`. Смена настроек одного чата не затрагивает остальные.
Удаление машины сбрасывает на сервере ссылки на неё: разговоры, которые на неё
указывали, `settings.execTarget`/`settings.defaultAgentId` и машину по умолчанию у
проектов (детали — «Подключение и жизненный цикл»).
Каталог выбирается через проводник машины; MCP `remote.bash` добавляет `cd` перед
командой. В системное описание политики попадают только навыки, отмеченные в
разговоре. Новый навык добавляется в общую политику выбранной машины, после чего
его можно включить чекбоксом в разговоре.

Единый `ChatRepo.resolveConversationMachine` выполняется перед каждым ходом и
используется также каталогом настроек и task-chat context: явный
`Conversation.execTarget` имеет приоритет, а `null` наследует персональный default
текущего пользователя (для проекта — default пары user–project). Проектный default
участвует только в задачах. Наследуемая отсутствующая, отозванная или offline-машина
заменяется первой доступной online-машиной из стабильного каталога; явная offline-
машина даёт ошибку. Если у проектного чата есть доступные машины, но online-кандидатов
нет, ход блокируется с понятным сообщением. Пустой проект у admin сохраняет legacy
server-side ход; `'none'` явно запрещает remote-команды. В `messages.exec_target` пишется неизменяемый снимок: в истории вопрос и ответ
лишь показывают, где выполнялся их ход, без селектора. Список разговоров также
показывает read-only машину последнего сообщения (`Conversation.lastExecTarget`),
а не элемент управления.

Выбранная машина — умолчание, а не предел: в ходе чата с проектом (и в ходах
CI-рана) модель видит остальные машины проекта и может явно адресовать им
команду или файловую операцию параметром `machine` remote-инструментов; список
и статус отдаёт инструмент `machines`. Настройки получают список через
`GET /api/conversations/:id/machines`: без проекта сервер возвращает только
личные машины, а в контексте проекта — объединение личных и привязанных к проекту
машин только для действующего участника. SQL `DISTINCT` и защитная дедупликация
в UI оставляют машину, доступную обоими путями, в единственном экземпляре.
Личные и проектные машины показаны раздельно; серверные, системные, чужие личные
и машины других проектов в ответ не попадают. Тот же `canUseAgent` проверяет
`execTarget` в PATCH разговора, поэтому устаревший клиент не может сохранить
отозванную машину. Если сохранённая явная цель исчезла из доступного списка, настройки
сбрасывают override в наследование, очищают связанные папку/навыки и показывают
уведомление. Endpoint помечает персональный default и фактическую effective машину опции
«наследовать», включая источник `fallback`; query `projectId` вычисляется в контексте
выбранного в настройках проекта, даже до сохранения связи чата. Task-chat context и
фактический ход используют тот же resolver; выбор одного участника не влияет на других.
После успешного удаления CI-workspace чат задачи снова сохраняет `execTarget = NULL`
и `workdir = NULL`, поэтому cleanup не превращает наследование в project override. REST проводника/однострочной
консоли принимает `projectId`, PTY несёт его в `pty.start`; сервер заново
проверяет доступ при каждой операции. Доступ ограничен машинами проекта —
детали в [llm.md](llm.md#проброс-bash-на-машину-пользователя).

## Проводник и файловые операции

`FsOp` (`fs.list/read/write/delete/rename/mkdir`) идут REST'ом на сервер
(`/api/agents/:id/fs*`), оттуда — агенту, ответ `fs.result`/`fs.error` по `opId`.

Пути в `FsOp` **абсолютные** (`absPath` = `toNativePath()`: `resolve` плюс
разворот MSYS-путей на Windows, см. «Windows — грабли»; пусто → `rootDir`
агента), поэтому читать можно любой файл вне зависимости от текущего каталога
проводника. Чтение (`fs.list`/`fs.read`) не требует `allowWrite` — ограничено
только `allowedDirs`; лимит на файл `FS_MAX_BYTES` = 32 МБ. На этом же `fs.read`
держится показ картинок, созданных моделью (`MessageImage`, см. `llm.md`):
новых сообщений в протоколе агента для них не понадобилось, поэтому
`AGENT_VERSION` не бампался.

### Просмотр и правка файлов

Для изображений сохраняется лимит автоматического предпросмотра 1 МиБ; для текста больше 204800 байт появляется команда «Показать первые 200 КБ». Она вызывает отдельный `MachineOps.readPrefix` через `operationsStore`, `RendererFsBridge.readPrefix` и `GET /api/agents/:id/fs/preview?path=…&projectId=…`; маршрут проходит ту же авторизацию машины. Реестр отправляет `fs.read-prefix` только агенту с возможностью `fs-preview` (версия 0.17.0 и новее) и принципиально не подменяет ограниченный предпросмотр полным чтением на старом агенте (`apps/server/src/agents/registry.ts`, `packages/shared/src/version.ts`).

**Корзина** (агент ≥ 0.15.0, `TOOL_MIN_VERSION['fs-trash']`): кнопка удаления
превращается в «В корзину» — `fs.trash` переносит элемент в
`<корень проводника агента>/.voicechat_trash/<ГГГГММДД-ЧЧММСС>__<имя>` (`fileOps.ts:fsTrash`,
корень и сама корзина в корзину не переезжают), `FsResult.trashedPath` возвращается
в UI, и под списком появляется полоса «перемещён в корзину · Вернуть» — возврат
это обычный `fs.rename` по `trashedPath`. Старый агент или мост без `trash`
удаляют безвозвратно, как раньше. REST: `POST /api/agents/:id/fs/trash {path}`;
мост `RendererFsBridge.trash?`.

**Копирование между машинами** (`POST /api/agents/:id/fs/copy-to {path, targetAgentId, targetDir?}`):
прямого канала между агентами нет, сервер читает файл `fs.read` у источника и пишет `fs.mkdir`+`fs.write`
на цель (лимит — тот же 32 МБ `FS_MAX_BYTES`). Без `targetDir` каталог — `<хранилище Sislexa цели>/incoming`
(`ensureDefaultStorage` создаст хранилище, если машина в сети и без него; иначе 409 «укажите каталог»).
Обе машины должны быть доступны пользователю (`canUseAgent`), цель — в сети и с `allowWrite`.
Мост: `RendererFsBridge.copyTo?`, `MachineOps.copyTo?`, результат `FsCopyResult {path, targetAgentId, size}`.

## Loopback HTTP-мост тестовых окружений (http.request)

С агента 0.13.0 сервер может выполнить HTTP-запрос к loopback машины: кадры `http.request` (сервер → агент, `AgentHttpRequest`: method/port/path/headers/bodyBase64) и `http.result`/`http.error` (агент → сервер) в `packages/shared/src/agentProtocol.ts`. Агент (`apps/agent/src/httpProxy.ts`) выполняет запрос строго к `127.0.0.1:<port>` — target host, как и в `tunnel.connect`, задать извне нельзя; тело ответа ограничено 5 MiB, таймаут 10 с, редиректам агент не следует (решает сервер). Серверная корреляция — `AgentRegistry.http()` по образцу fs-операций (таймаут ответа 15 с, гейт версии `http-proxy` ≥ 0.13.0, дисконнект отклоняет pending).

Потребитель моста — `/api/preview` (Web Reader): виртуальный host `<agentId>.machine.internal:<port>` доставляется агентом, а не сетью; доступ проверяет `MachinesRepo.canUseAgentForPreview` (владелец машины либо share машины в любом проекте, где пользователь — активный участник). Внутренние редиректы окружения на `127.0.0.1`/`localhost` возвращаются на мост той же машины; редирект наружу не следуется. Ответ проходит общий rewrite и cookie-контейнер превью, поэтому логин в окружение и относительные ссылки работают как на публичных сайтах. Детали Reader-стороны — [ui.md](ui.md), раздел «Тестовые окружения проекта в Web Reader».

## Watchdog агента

`apps/server/src/agents/watchdog.ts` (`createAgentWatchdog`): раз в минуту (`server.ts`, таймер `unref`)
проходит `db.machines.listAllAgents()` и по машинам, у которых агент когда-то был (`lastSeen` не null), но сейчас
офлайн дольше `config.agentOfflineAlertMs` (`VC_AGENT_OFFLINE_ALERT_MIN`, по умолчанию 10 мин, 0 — выключить),
один раз пишет `machine_events(state='offline')` и публикует владельцу WS `machine.status` (`MachineStatusEvent`)
через `ciRunManager.publish`. Тревога держится в памяти до возврата машины: `registry.onChange` → событие
`online` с `offlineForMs` и снятием тревоги. App показывает красный тост «не в сети уже N мин» (до закрытия)
и зелёный «снова в сети». Автоперезапуск процесса агента — дело установщика (`unixInstall.ts`: launchd
`KeepAlive`, systemd `Restart=always`); watchdog замечает, когда это не помогло. Тесты — `watchdog.test.ts`.

## Здоровье машины в шапке чата

`packages/shared/src/machineHealth.ts`: `machineHealth(agent, AGENT_VERSION, now)` сводит `AgentInfo`
в `{level: ok|warn|offline, label, details[], warnings[]}` — детали для тултипа (версия агента, CPU,
память, свободное место `/` и рабочего каталога, возраст телеметрии), предупреждения — то, о чём стоит
сказать до хода: машина не в сети/не найдена, агент старее `AGENT_VERSION`, телеметрия старше
`STALE_TELEMETRY_MS` (3 мин), свободно меньше `LOW_DISK_BYTES` (1 ГБ), память занята >95 %.
В шапке чата вместо имени машины — `MachineHealthBadge` (`data-testid="head-machine"`, цветная точка,
клик ведёт в «Машины»), над строкой ввода — `MachineHealthWarnings` (`role=status`). Задержки/пинга у
агента нет — «задержкой» служит возраст телеметрии.

## macOS — грабли

**Сломанные Xcode Command Line Tools ломают сборку нативных npm-модулей.**
Симптом: `npm ci` падает на пакете с нативным аддоном (например,
`better-sqlite3`) с ошибкой node-gyp `fatal error: 'climits' file not found` —
компилятор не находит стандартные C++-заголовки, хотя каталог
`/Library/Developer/CommandLineTools` существует и `xcode-select -p` на него
указывает. Такое случается после обновления macOS: CLT остаются от старой
версии системы без заголовков под новый SDK.

Диагностика одной командой (должна завершиться без ошибок):

```bash
echo '#include <climits>' | c++ -x c++ -c - -o /dev/null
```

Починка — переустановить CLT (нужен GUI-диалог macOS, из агента не выполнить):

```bash
sudo rm -rf /Library/Developer/CommandLineTools && xcode-select --install
```

Обычно проблема маскируется: у популярных аддонов `prebuild-install` скачивает
готовый бинарник с GitHub Releases и компилятор не нужен. Но скачивание может
сорваться (наблюдался `socket hang up` при живой сети — флаки GitHub), и тогда
npm тихо падает в сборку из исходников, которая на такой машине невозможна.
Разовый обход без починки CLT — подложить скачанный тарболл в npm-кэш,
prebuild-install сначала смотрит туда:
`{npm_cache}/_prebuilds/<hash>-<pkg>-v<ver>-node-v<abi>-darwin-arm64.tar.gz`
(так был разблокирован merge-ран CHAT-181 на MacBook: кэш merge-клона —
`{repos_root}/{project}/.merge-npm-cache`). Новая версия пакета или Node меняет
имя тарболла — кэш перестанет спасать, нужен рабочий компилятор.

## Жизненный цикл PTY-сеанса

PTY-процесс принадлежит `AgentRegistry`, а не WebSocket браузера. Закрытие модалки,
размонтирование xterm, переключение вкладки или обрыв браузерского WS только снимают
подписку (`ptyDetach`): `ptyId` остаётся живым и при следующем `pty.start` с тем же id
сервер возвращает накопленный вывод и меняет размер, не создавая второй shell. Вывод
держится кольцевым буфером **200 KiB** на сеанс (`PTY_OUTPUT_CAP_BYTES`), старые куски
вытесняются. Поэтому повторное открытие терминала возвращает cwd, переменные и
запущенный процесс; мост повторяет подписку после каждого reconnect WS (`pty.onConnected`
поверх `WsClient.onConnected`).

Умирает сеанс тремя способами: явная кнопка «Завершить сеанс» или крестик вкладки
(`pty.kill`), отключение агента (вкладка получает `pty.error` «Машина отключилась»)
и **таймер простоя 30 минут** без подписчика (`PTY_IDLE_TTL_MS`): отписались и не
вернулись — реестр сам шлёт агенту `pty.kill`, иначе забытые shell'ы копились бы до
перезапуска сервера. Возврат к сеансу до срока таймер снимает.

Вкладки живут в сторе `packages/ui/src/store/ptySessions.ts` (`PtySessionStore` —
контракт в `components/machine.ts`): список `{ptyId, agentId, cwd}` плюс активная
вкладка, с сохранением в `localStorage`, поэтому сеансы переживают и закрытие
утилиты, и F5. Сеансов может быть несколько на одну машину и на разные машины;
«Новый сеанс» всегда заводит новый `ptyId`, а открытие утилиты по (машина + каталог)
переиспользует существующую вкладку. Убийство PTY делает только тот, кто закрывает
вкладку — стор сам ничего не убивает.

## Постоянное хранилище машины

Пользовательская машина может иметь один или несколько корней Sislexa. Сервер хранит их
в `machine_storages` с устойчивым id, id машины, абсолютным `rootPath` и версией
формата; повторная настройка той же пары машина+путь сохраняет прежний id. REST-контракт
находится в `apps/server/src/routes/agents.ts`, общие типы и правила путей — в
`packages/shared/src/projects.ts`. Настройка разрешена только владельцу online-машины.

Сервер принимает абсолютный нормализованный путь в синтаксисе ОС машины: POSIX,
Windows drive, UNC или MSYS `/c/...`. Корни дисков и сетевых ресурсов, относительные
и ненормализованные пути, а также выход за `policy.allowedDirs` отклоняются до
регистрации. Агент версии 0.11.0 передаёт `telemetry.os.homePath`; из него интерфейс
предлагает `.sislexa/storage` в домашнем каталоге пользователя, с корректным разделителем
целевой платформы.

Регистрация атомарна относительно серверной БД: сначала сервер проверяет существующий
`.voicechat/storage.json`, создаёт минимальную служебную структуру, проверяет доступ к
корню и при новом каталоге записывает и перечитывает marker; лишь затем появляется
строка `machine_storages`. Корректный marker незарегистрированного хранилища можно
подключить с сохранением его id. Marker текущего каталога принимается повторно, а
повреждённый JSON, конфликт id или каталога и неподдерживаемая версия дают ошибку и
не перезаписываются. Ошибки прав и отсутствующего каталога или диска переводятся в
понятные пользователю сообщения.

Список хранилищ отражает файловую систему, а не только соединение с агентом:
`offline` означает отключённую машину, `ready` — доступный каталог с совпадающими
id и версией marker, `read-only` — marker читается, но контрольную запись создать
нельзя, `unavailable` — недоступный каталог либо отсутствующий или конфликтующий
marker. Первое хранилище помечается основным. Проверка выполняется при загрузке списка
машин и вручную действием «Повторить проверку»; write-probe сервер удаляет после
успешной проверки.

`DELETE /api/agents/:id/storages/:storageId` removes a storage record of the owner's
machine (files on the machine stay). It refuses with `409 storage_in_use` and
`usedBy` (`projects`, `chats`, `workspaces`, `environments`) while anything still
references the storage, so a stale record (for example a deleted home directory)
can be cleaned without unbinding a project. With `?moveTo=<storageId>` (another storage of
the same machine) the route first re-points project machines, chat bindings, conversation
workspaces and environments to that storage, rebasing absolute paths under the old root,
and then deletes the record.

### Default machine storage and migration

`agents/defaultStorage.ts` owns Core's registration and binding adapter, but not a
second path policy: `defaultStorageRoot` delegates to the shared
`recommendedMachineStoragePath` for POSIX, Termux, macOS and Windows, then
normalizes the result for the target platform. `ensureDefaultChatBinding` is used
by generated images, uploads, retouching and publication before their first
machine-backed write.

On first telemetry, `machines/module.ts` checks for a pending move before calling
`ensureDefaultStorage`. For an online machine with no registered roots, Core uses
`telemetry.os.homePath` and the platform to create `~/.sislexa/storage`
(`%USERPROFILE%\.sislexa\storage` on Windows, `$HOME/.sislexa/storage` in Termux).
The path must satisfy the machine policy. Core reuses the storage ID from
`.voicechat/storage.json` or creates a marker and registers the root.

For machine-backed files, `ensureDefaultChatBinding` keeps existing bindings.
A new binding uses the first storage and the [shared path rules](shared.md#machine-storage-paths).
Conversation titles are display labels. Task chats use the project's chat directory.

An explicit [migration request](protocol.md#machine-storage-migration) moves the
registered `<home>/ChatAI` root. A missing legacy registration returns `unchanged`.
Offline requests persist in `pending_storage_moves` until a later agent connection.
For merge runs, `machineBusy` uses the active statuses from
`idx_merge_runs_one_active_task`: `queued`, `checking`, `fetching`, `merging`,
`resolving_conflicts`, `kb_update`, `testing` and `pushing`. A `decision_required`
run never blocks migration, regardless of task state or later retries.

Core checks CI, merge, task preparation and CI test runs, undeleted dev stands
when the table exists, and environments being provisioned or removed. A busy
machine refuses the move. A live `VC_REPO_DIR` below the old root blocks the rename.

`agents/storageMigration.ts` creates the parent, verifies the storage marker,
renames the directory through the agent and links the old name to the new root
(Windows junction, POSIX symlink). An existing destination needs the same marker
and a compatible legacy entry. This allows a retry after a disconnect or SQL
rollback without repeating the rename. The filesystem steps precede the
[database transaction](data-auth.md#machine-storage-moves).

#### SK-188 recovery for ChatAI and machine_storages

Core's `agents/defaultStorage.ts` uses the first registered storage. Connecting
an agent with a `ChatAI` directory alone does not request migration. The source
must match the owner's registered `machine_storages.root_path` exactly.
These POST routes execute immediately without a dry run. They use registry
filesystem calls and `exec` for the link. They do not invoke `migrate-layout`,
move the agent installation, data or separate Git root, or consume a layout report.

An offline agent or unusable home path queues one request per machine.
Core also queues before rename. An initial `busy` does not enqueue a new request.
Retry after activity stops. A pending request survives `busy` or `conflict`
and is retried on the first telemetry of a subsequent connection. The same
server process shares one in-flight promise per machine.

For `conflict`, check for a separately registered destination, a nested
`VC_REPO_DIR`, and the directory types and marker IDs. After rename the new
directory must carry the original ID. The old entry may be missing or a symlink
with that same ID. A failed link or SQL transaction leaves the disk changes
in place. Correct the cause and repeat the request. Successful commit or
`unchanged` clears the queue. See `agents/storageMigration.test.ts` for
disconnect, rollback and retry cases.

Пользователю каталог показывает `ChatStorageCard` (`packages/ui/src/components/ChatStorageCard.tsx`):
чип `📁 <relativePath>` в шапке чата (клик — проводник машины в каталоге чата) и карточка в разделе
«Файлы чата» настроек разговора с абсолютными путями вложений/артефактов/`.generated`, кнопками
«Скопировать путь» и «Открыть в проводнике». В режиме машинного хранилища `GET /api/conversations/:id/storage`
возвращает `ChatStorageView`: привязка + `rootPath`, `status` хранилища (`offline`, если машина не в
сети) и `directories` (`chatStorageDirectories` в `packages/shared/src/projects.ts`). App перечитывает
привязку при смене чата, закрытии настроек и смене состояния хода — так чип появляется сразу после
первой записи файла.

### Каталоги проектной машины

Проектная машина хранит выбранный `storage_id` и единую схему из семи назначений:
рабочий checkout проекта, корень репозиториев Feature Run, merge-клоны, production,
staging, feature-preview и task/CI workspace. Канонические имена назначений и
платформенно корректные абсолютные рекомендации определяет
`packages/shared/src/projects.ts`; все рекомендации находятся под
`<storageRoot>/projects/<projectId>`. Совместимые колонки
`project_machines.path` и `repos_root` не являются отдельной конфигурацией:
сервер проецирует в них соответственно `projectWorkdir` и `reposRoot` из
`directories_json` (`apps/server/src/db/database.ts`).

Каждое назначение содержит путь и признак `override`. Значение без override обязано
точно совпадать с заново вычисленной рекомендацией и оставаться внутри storage;
override допускает другой абсолютный нормализованный путь. Валидатор отклоняет
отсутствующие назначения, traversal и ненормализованные пути, совпадение или
вложенность любых двух каталогов. Сервер дополнительно проверяет принадлежность
storage машине, границы `policy.allowedDirs`, online-состояние и marker, а до
сохранения создаёт все каталоги и проверяет/создаёт
`projects/<projectId>/project.json` (`apps/server/src/routes/projects.ts`).

При добавлении машины проекта используется явно переданный storage либо первый
зарегистрированный (основной); без storage остаётся неготовая legacy-связка. При
первом добровольном выборе storage прежние непустые `path` и `repos_root`
переносятся как overrides. При смене storage overrides сохраняются, а только
managed-назначения пересчитываются относительно нового корня. Любое назначение можно
переопределить отдельно и сохранить; «Сбросить» переводит только его обратно в
managed-режим с текущей рекомендацией. Эти операции и рекомендации показывает
`packages/ui/src/components/ProjectMachinesSettings.tsx`.

Готовность в `ProjectMachine.readiness` требует выбранного storage, полной схемы,
`path` и `reposRoot`; UI добавляет фактические причины offline, read-only и
unavailable и показывает их в индикаторе готовности.

Merge использует отдельную readiness поверх общей готовности проектной машины
(`MergeRunManager.checkReadiness` в `apps/server/src/merge/runManager.ts`). При
наличии `storage_id` постоянный клон и npm-кэш вычисляются общим кроссплатформенным
helper `managedMergeClonePaths` как `projects/<projectId>/merge-clones/repository`
и соседний `npm-cache`. Назначение `mergeClones` обязано быть полным каноническим
managed-путём без override: сервер проверяет нормализацию и traversal, принадлежность
storage выбранной машине через DB join, marker, `allowedDirs`, отсутствие симлинков
во всех компонентах пути и запись временного probe. Существующий каталог можно
переиспользовать только как Git-репозиторий с канонически совпадающим origin;
обязательные `main` и feature refs также проверяются до создания каталога или clone.

Этот preflight не создаёт клон и используется одинаково endpoint готовности машин,
POST старта, retry и самим исполнителем перед файловыми/Git-мутациями. Поэтому UI
заранее отключает неподготовленную машину и показывает точный readiness message, но
сервер не доверяет устаревшему результату клиента. Если `storage_id` присутствует,
ошибка storage блокирует merge без fallback; `reposRoot` используется только когда
MachineStorage полностью отсутствует. Неожиданные каталоги автоматически не переносятся
и не удаляются; legacy-данные переносятся только отдельным подтверждаемым протоколом ниже.

Настройка встроена в таблицу «Машины» (`packages/ui/src/components/MachineStatus.tsx`).
Она показывает основной путь, фактический статус и версию формата, позволяет взять
рекомендуемый путь или ввести существующий абсолютный каталог и проверить его перед
подключением. Настройку можно отложить: терминал и команды остаются доступны, но
постоянное хранение вложений, файлов чатов и окружений остаётся ненастроенным.
Каталоги пользовательских данных создаются лениво.

Файловая директория разговора хранится отдельно от `conversations.workdir` в
`chat_storage_bindings`: `conversationId + machineId + storageId + relativePath`.
GET `/api/conversations/:id/storage` first checks conversation ownership. For the Storage backend, the GET returns `ConversationFileStorageView` or null
before first use. Entries are scoped to the mapped folder. Unmigrated spaces
are listed separately in `legacySpaces`. See [the file API](protocol.md#core-file-storage-and-chat-settings).
For the machine backend, an existing owned conversation without a machine storage binding returns HTTP 200 with JSON `null`, matching the nullable `conversations:getStorage` IPC result. Missing or inaccessible conversations return 404. A bound conversation returns its existing `ChatStorageView`; the read does not create a binding.

Контракт доступен через `GET/PUT /api/conversations/:id/storage`; при пустом
`relativePath` сервер выбирает изолированный путь обычного, проектного или task-чата.
Абсолютные пути, пустые/небезопасные сегменты и `..` в относительной части отклоняются. Поэтому перенос корня не
требует обновлять каждую привязку чата, а рабочий Git-cwd остаётся независимым. Типы,
валидация и построители рекомендуемых путей находятся в `packages/shared/src/projects.ts`;
там же зафиксированы пути `projects/<projectId>/environments/{production|staging}` и
`projects/<projectId>/tasks/<taskId>/environments/test`.

При сохранении привязки сервер лениво создаёт `global`, `chats`, `projects`,
изолированный каталог разговора с `attachments`, `artifacts`, `.generated` и
`chat.json`, а для проектного/task-чата — `shared`, `project.json`, `task.json`,
`runs` и окружения. Production, staging и task-test получают собственные `app`,
`config`, `logs`, `artifacts`, `temporary/repository` и `environment.json`; корень
`previews` создаётся заранее, но конкретный preview появляется только после явной
операции. Новый feature-preview использует `PreviewEnvironment.id` как стабильный
preview id и размещает checkout в
`projects/<projectId>/tasks/<taskId>/environments/preview/<previewId>/temporary/repository`.
Перед каждым lifecycle-действием manager заново подтверждает машину, storage marker,
политику путей, запись и отсутствие симлинков; persisted metadata связывает storage,
машину и preview root. `environment.json` дополнительно фиксирует identity окружения.
Remove удаляет этот root только после Docker cleanup и точной сверки metadata с
manifest; legacy-записи без managed metadata не мигрируются и не подвергаются
файловому cleanup. Источники lifecycle — `apps/server/src/preview/manager.ts`,
контракт и общий path helper — `packages/shared/src/preview.ts` и `projects.ts`.

Новые вложения разговора с такой привязкой записываются в его `attachments` внутри
выбранного storage. Без привязки сохраняется совместимый `.voicechat_uploads` в корне
проводника; старые файлы не перемещаются и не удаляются.

Кнопка «+ Новый» теперь открывает явную форму создания с разделом «Файлы чата»
(`packages/ui/src/App.tsx`). При открытии форма выбирает эффективную online-машину;
если её нет — online-машину из `settings.defaultAgentId`, затем первую online-машину.
Для неё выбирается основное хранилище со статусом `ready`, а при его отсутствии —
первое `ready`. Неготовые хранилища видны, но недоступны для выбора. После создания
сохранённого разговора форма вычисляет рекомендуемый относительный путь через
`recommendedChatStoragePath`: `chats/<conversationId>` для обычного чата или
`projects/<projectId>/chats/<conversationId>` для проектного, и сохраняет
`chat_storage_bindings` до перехода на `/chat/<id>`. Пользователь может заранее
задать только безопасный относительный путь; абсолютный корень берётся из
зарегистрированного storage и не редактируется. Если ready-хранилища нет, форма явно
остаётся во временном legacy-режиме `.voicechat_uploads` и ведёт в настройки машины.

В настройках существующего разговора отдельный раздел «Файлы чата»
(`packages/ui/src/components/ConversationSettings.tsx`) показывает машину хранения,
основной storage и итоговый каталог. Можно выбрать другое ready-хранилище и изменить
относительный каталог; offline/unavailable варианты остаются видны, но отключены.
Рабочий Git-cwd настраивается независимо. Смена проекта только предлагает storage
эффективной машины, а сохранённая привязка меняется после сохранения настроек.

### Managed Git workspace разговора

Фактический Git workspace разговора хранится отдельно и от файловой привязки
`chat_storage_bindings`, и от legacy `conversations.workdir`: таблица
`conversation_workspaces` связывает разговор с project/machine/storage, режимом,
закреплённым `baseSha`, веткой, каноническим путём, состоянием и диагностикой.
`VoiceChatDb` публикует эту запись в `Conversation.workspace`; произвольный cwd при
наличии managed workspace в настройках не показывается. Общие режимы и состояния
описаны в `packages/shared/src/projects.ts`, а UI показывает фактические mode/state,
SHA, ветку, путь и диагностику в шапке и настройках разговора.

Для обычного проектного чата общий helper строит изолированный путь
`projects/<projectId>/chats/<conversationId>/workspace/repository` и соседний
`workspace.json`; идентификаторы проходят ту же проверку безопасного относительного
пути и результат обязан оставаться внутри storage. Manifest format version 1
описывает project main и chat workspace, включая канонический путь, origin, ветку и
machine/storage identity.

`ProjectMainSnapshotCoordinator` в `apps/server/src/turns.ts` задаёт process-wide
reader/writer координацию по тройке project/machine/storage: параллельные читатели
совместно используют один refresh и получают один закреплённый SHA с идемпотентным
`release`, а invalidation ждёт ухода активных readers и выполняется единственным
writer. Production-ход Git-проекта дополнительно проходит обязательный системный
preflight общей проектной копии: сервер проверяет clean worktree и базовую ветку,
выполняет fetch + merge `--ff-only`, сверяет локальный SHA с `origin/<base>` и
только затем запускает LLM, добавляя подтверждённый SHA в промпт. Diverged-ветка,
offline-машина и ошибка fetch блокируют ход вместо работы по устаревшему коду.
Уже созданный `task_workspace` не переключается на main: его feature-веткой
управляет CI lifecycle.

The agent caps one non-streaming command result at 200 KiB in
`apps/server/src/agents/registry.ts`; after the cap is crossed it appends the
truncation marker and ignores later chunks. A large fast-forward can therefore
finish successfully while its file statistics push the final `AUTOHEAL` and
`BASE_SHA` lines out of the result. `projectMainRefreshScript` in
`apps/server/src/server.ts` uses `fetch --quiet --no-tags` and
`merge --ff-only --no-stat` to keep successful output small without suppressing
Git errors. It prints the optional recovery notice and required SHA only after
HEAD exactly matches `refs/remotes/origin/<base>`. `syncProjectWithRetry` in
`apps/server/src/projectSync.ts` still treats exit code 0 without a full
40-character `BASE_SHA` as an error.

Источники грязи в этой копии закрыты по одному: Make-push удалён, а Make-чат
вообще не получает доступа к машине (`turns.ts`, флаг `makeChat`; подробности —
[llm.md](llm.md)). Ему остаётся разовое обновление копии до `origin/<base>` при
создании чата (`refreshProjectMain` в `server.ts`, best-effort). Остаются
легитимные источники: Git-панель проекта, чаты задач и человек в IDE.

Dirty-копия и оставленная в ней чужая ветка больше не блокируют ход и подготовку:
`projectMainRefreshScript` (`apps/server/src/server.ts`) лечит их сам, потому что
копия общая — её же берут Git-панель проекта (`POST /api/projects/:id/git/checkout`
для workspace вида `project-worktree`), чаты задач и человек в IDE, и после их
работы в ней штатно остаются незакоммиченные правки на ветке задачи (реальный
случай 2026-09-04: подготовка CHAT-408 упала на копии, оставленной на `CHAT-407`
с правкой `packages/ui/src/styles/app.css`). Автолечение ничего не выбрасывает:
правки уезжают в `git stash push --include-untracked` с именем
`vc-autosync-<UTC YYYYmmdd-HHMMSS>` (identity задаётся флагами `-c user.name/-c
user.email`, иначе stash падал бы на машине без настроенного git-пользователя),
затем копия возвращается на базовую ветку — `git checkout <base>`, а если
локальной ветки нет, `checkout -B <base> refs/remotes/origin/<base>`. Что сделано,
скрипт печатает строкой `AUTOHEAL=<текст>`; `ensureProjectMainCurrent` разбирает её
в `autoHealed`, подготовка пишет это в системный лог попытки, а ход добавляет в
промпт (с запретом восстанавливать спрятанное самостоятельно) — иначе исчезнувшие
из файлов правки выглядели бы для модели и человека загадкой. Остановка (exit 66)
остаётся там, где автолечение небезопасно: git отказал в stash (например
незавершённый merge с конфликтом — индекс unmerged) или дерево осталось грязным
после него; ветку, которую не удалось переключить, — exit 67. В обоих случаях
сообщение по-прежнему называет мешающие записи, а кнопка «Исправить копию» в чате
(`fix` + `skipProjectSync`) остаётся резервным путём для разбора моделью. Не
трогается кириллица рядом с переменными в тексте: под `set -u` `$var»` читается как
имя `var»` и скрипт падает `unbound variable` — поэтому в сообщениях стоит
`\${var}`.

Две границы preflight намеренно мягкие (инцидент 2026-09-02: после включения
preflight ни один чат Git-проекта на проде не отвечал). Во-первых, каталог
`projectWorkdir` (`…/projects/<id>/worktree`) привязка машины создаёт пустым —
`materializeProjectMachine` делает только mkdir, клона туда никто не кладёт, поэтому
пустой или отсутствующий каталог preflight сам клонирует `git clone --branch <base>`
по `gitUrl` проекта (как релизы и preview); непустой каталог без репозитория остаётся
ошибкой без перезаписи. Репозиторием считается корень рабочего дерева по
`rev-parse --show-toplevel`, так что принимается и каталог от `git worktree add`
(`.git` — файл), а подкаталог чужого репозитория — нет. Во-вторых, если машина хода
унаследована чатом, но к проекту не привязана (`getProjectMachine` → null: свежий
проект, машина пользователя по умолчанию), preflight пропускается, а модели в промпт
добавляется предупреждение, что копия проекта на этой машине не проверялась —
блокировка здесь лишала бы Git-проект без привязок чата вообще.

Новый CI-workspace при наличии storage машины живёт в стабильном
`projects/<projectId>/tasks/<taskId>/environments/test/temporary/repository/<taskKey>`;
повторный ран той же задачи переиспользует этот путь. Если storage ещё не настроен,
раннер продолжает использовать legacy `project_machines.reposRoot`.

Общие типизированные контракты manifest format version 1 находятся в
`packages/shared/src/manifests.ts`. `environment.json` фиксирует канонические project,
необязательный task, kind, machine/storage identity и время создания; task обязателен
для test/preview и запрещён для production/staging. Для каждого типа запуска общий
контракт задаёт неизменяемый `runs/<runId>/run.json` и терминальный `report.json`, а
`managedRunManifestPaths` строит их платформенно корректные пути. Парсеры используют
allowlist полей, проверяют версию, UTC-время, commit SHA, статусы и безопасные
относительные artifact paths; чтение различает absent, corrupt, unsupported и conflict.

Серверный publisher в `apps/server/src/manifests.ts` сначала валидирует каноническое
значение, подтверждает уже существующий эквивалентный файл, а новый публикует через
уникальный temp-файл в целевом каталоге и rename с контрольным перечитыванием. Уже
существующий повреждённый, будущей версии или конфликтующий manifest не
перезаписывается. Сейчас environment manifest материализуется для managed production,
staging и preview. Run/report writer подключён к preview lifecycle; development, QA,
merge и release принимаются shared-контрактом, но их менеджеры эти два файла пока не
публикуют. TTL-очистка `.generated` не реализована.

### Миграция legacy-каталогов

Owner запускает dry-run через `POST /api/storage-migrations`, передавая online-машину,
зарегистрированный MachineStorage и явный список источников с назначением в chat,
project, task, environment либо `undefined`. Перед инвентаризацией сервер заново
проверяет владение машиной и storage, `allowedDirs` и совпадение marker. Общий контракт,
канонические назначения и кроссплатформенные проверки пути находятся в
`packages/shared/src/migration.ts`, REST — в
`apps/server/src/storageMigration/routes.ts`.

`StorageMigrationManager` (`apps/server/src/storageMigration/manager.ts`) во время
dry-run только читает источники и назначения и сохраняет неизменяемый план: размер,
mtime, SHA-256, назначение, вычисленный managed-путь, конфликт и статус каждого объекта.
Неопределённые назначения не получают цель и не копируются. Конфликтами считаются
небезопасный выход из storage, перекрывающиеся назначения и уже занятая отличающимся
содержимым цель; сравнение путей на Windows регистронезависимо. Существующий целевой
файл того же размера и checksum допускается как уже опубликованное содержимое.

Копирование — отдельный `POST .../:id/copy` с `confirm: true`. Перед каждым объектом
источник повторно сверяется с dry-run по размеру и SHA-256; изменившийся получает
`source-changed`. Новый файл пишется под уникальным `.partial`-именем, публикуется
rename и перечитывается для проверки размера и checksum. Состояние плана, прогресс,
аудит и соответствия legacy→managed сохраняются атомарной заменой единого JSON-снимка
`<dataDir>/storage-migrations.json`. При сбое план становится `copy-interrupted`;
повторный copy продолжает его, заново проверяя источник и уже опубликованную цель, а
не принимая partial-файл. План и аудит доступны только создавшему его пользователю.

Удаление источников не является частью copy: `POST .../:id/delete-sources` требует
нового `confirm: true` и завершённого копирования. Удаляются только элементы со
статусом `verified`, причём непосредственно перед safe-delete источник ещё раз
сверяется с исходными размером и checksum; изменившийся источник остаётся на месте с
событием `delete-skipped`. Все подтверждения, пропуски, проверки, сбои, возобновления
и удаления фиксируются в audit log плана.

## Dev stand processes

`AgentRegistry.devProcess(agentId, method, request)` forwards `devProcess.start/stop/status/logs`
(dev-lane-v1) to the agent and correlates the answer by `requestId` and agent. Start waits up to
10 minutes (dependencies and readiness), other methods 60 s; a disconnect rejects pending requests.
Errors keep the dev stand code as a `<code>: <message>` prefix. Kanban reaches it through the Core
RPC `machines.devProcess` (and the machines process RPC `devProcess` in remote mode).
The registry expands the contract's `owner/name` repository shorthand (`DEV_COMPONENT_REGISTRY`) into
`https://github.com/owner/name.git` before `devProcess.start`, because the agent passes the value to
`git clone`; full URLs, scp-style remotes and local paths are unchanged.

## Android supervisor and bundle persistence

In the Agent owner repository at `origin/dev` commit `7d90ff4`, Android starts the
runtime with `VC_AGENT_SUPERVISOR=android` in `AgentService.kt`. `SelfUpdater`
receives that environment value, and `apps/agent/src/connection.ts` includes it as
`supervisor` in `agent.register`; this is the signal Core uses for automatic bundle
offers.

`apps/android/app/src/main/java/com/sislexa/android/Runtime.kt` does not replace an
existing `voicechat-agent.cjs` while unpacking APK assets, so a bundle installed by
self-update survives an APK upgrade. The same runtime restores
`voicechat-agent.cjs.prev` when a pending self-update has remained unconfirmed for
90 seconds, then clears the pending marker. Consequently the self-updated JS bundle
remains the delivery path for new Agent behavior on upgraded Android installs while
APK bundle replacement is intentionally suppressed.

The `read` machine tool resolves attachments of the current turn first (by upload id, printed path
such as `storage:<space>/<path>`, or file name), the same way `image` does; such a file lives in file
storage and has no machine cwd.

## Command queue in model tools

`mcp/commandQueue.ts` sends tests, type checks, builds and benchmarks of a `bash` call to the queue of an agent with
the `commandQueue` capability; other agents run them directly. The call stays open until the job ends or its timeout
passes, because every early answer costs the model a whole turn; `queue_status` waits up to 60 seconds. Stopping the
turn or cancelling the run cancels the job. The queue keeps commands on disk, so a turn with secret variables never uses it.
