---
updated: 2026-12-25
checked: a7cbda58d

title: "Make: браузер ассистента"
aliases:
  - headed-windows-on-the-users-machine
  - browserWindow.ensure
areas:
  - apps/server/src/makeBridge/machineWindowRunner.ts
  - apps/server/src/routes/rest.makeBrowser.test.ts
  - apps/server/src/db/repos/chat.ts
  - apps/server/src/server.ts
---

# Make: браузер ассистента

For Make flows, Core observes usage on each child transport in `turns.ts`.
The [context report](../protocol.md#turn-context-quality) marks these calls
with `basis: child`. Browser actions and tool results are not separate model calls.

## Studio prompt source boundary

Make browser context in `turns.ts` receives the attempt's builtin resolver;
QA and mode instructions can therefore use versioned source text. Browser
availability, tool admission and read-only handling remain code checks.
Laboratory isolation suppresses ordinary Make text-file side effects, and
stage replay sends a tool-free request. This does not change ownership of the
Make preview bridge. See [runtime](../server-internals.md#built-in-text-runtime).

The [machine screen and media tools](../machines.md#remote-screen-and-browser) are
excluded from Make-scoped remote MCP requests. Make retains its own browser
routing described below.

План: `make-browser-v1`. Этот срез делает первую часть
задач B01 и C01. В Core нет локального `docs/plans/make-browser.md`, поэтому имя
плана приведено как текст, без относительной ссылки.

Make-browser — браузерный маршрут ассистента Make, а не отдельный исполнитель:
Claude или Codex выполняет ход, а страница открывается в браузере привязанного
чата Web Reader или Playwright Reader того же пользователя. Чат Make хранит
ссылку на Reader-чат в `conversations.make_browser_session`
(`Conversation.makeBrowserSessionId`). Если выбран embedded stand, он имеет
приоритет; иначе `makeBrowserSession` проверяет владельца, вид Reader и capability,
после чего выбирает пользовательскую panel либо server-side Chromium.

- `GET /api/conversations/:id/make-browser` — сессии пользователя в его пространстве:
  движок (`panel` или `chromium`), место выполнения (`user_panel` или
  `browser_runner`), текущий адрес, доступность и причина недоступности.
- `POST /api/conversations/:id/make-browser` `{ sessionId | null }` — привязка.
  Цель ищется по id вызывающего пользователя, поэтому чужую сессию привязать нельзя;
  привязываются только чаты Web Reader и Playwright Reader и только к чату Make.

Поле не входит в канонические настройки чата (`CHAT_SETTING_OWNERS`): этот список —
часть замороженного публичного контракта с опубликованным хэшем.

В ходе Make `turns.ts` выдаёт токен Browser MCP на привязанный чат, а не на сам чат
Make, и передаёт `previewSurface`: `chromium` для Playwright и для Web Reader в режиме
Chromium, иначе `panel`. Движок меняется переключением движка самого чата Web Reader,
без смены модели и чата Make. Промпт получает блок «Браузер Make»: какой чат и движок,
где выполняется действие, требование называть маршрут и писать «неизвестно» для
неизвестной машины, запрет молча подменять браузер и правило «файлы — только make_*».
Без нужной возможности (`web-reader.use` или `playwright-reader.use`) инструменты не
подключаются, а блок объясняет причину.

Режим `panel` выполняет действия только в клиенте, где открыт этот чат Web Reader.
Для работы без открытой панели нужен движок Chromium.

## Model API stand restriction

In isolated Lab turns, Core skips the staged Make flow and uses the
sandbox working directory. Before dispatch the Lab gateway removes
`makeSources`. Stage replays also remove the Make MCP endpoint.

On a model API stand, Core can still edit Make files through its own configured
Make MCP endpoint. `makeTextFilesContext` reads a bounded file snapshot into
the user prompt and places the `<make-file>`/`<make-delete>` output protocol
in `systemPrompt`. Core filters file bodies from live chat output and applies
the completed blocks through Make. An explicit Plan request forbids writes.
This text path does not give the model browser, shell or Make MCP tools.

Core bounds embedded stand lookup and bound browser session resolution with
the chat preparation deadline. Staged Make flows manage child deadlines
internally because they suppress child session events.

The Make browser/tool assembly described below requires effective workspace
mode. With `VC_CHAT_MODEL_API=true`, Core disables it when tool transit is unavailable
or `VC_CHAT_TEXT_ONLY=true`; then the request omits Make MCP, browser/remote tools
and `toolOnly` on the consumer. The provider can still supply its own
[Web grant](../llm.md#web-tools-in-chat-turns) in tool-only mode.
Authorized tool transit can preserve the consumer's own workspace
tools. This does not change the stored browser binding or its HTTP management contract.

## Scoped Make execution

Laboratory isolation in `turns.ts` disables the regular Make flow.
`lab/effects.ts` treats preview tools as external effects. Browser actions
cannot reach the live Make session through that grant. Stage replays run
text-only without MCP grants.

`makeBrowserPromptBlock` accepts a built-in text resolver for the browser tools, site, reading, routing and browser switch instructions. Without a resolver it uses the original strings.

Temporary Make stages in `turns.ts` clear the previous CLI/Claude session and
start without a resume ID. UI and parallel test flows bypass automatic Make
planning. Core supplies the UI testing instruction to `makeFlowClient` unless
the corresponding context item is disabled. Lean runs omit optional context
through `leanOmissions`.

Make file tools use a separate Storage authority from browser/preview execution.
For sessionless owner MCP calls, paired SM-47 Make/Core versions preserve the
service credential and verify signed user/conversation authority; see
[Make MCP Storage admission](../data-auth.md#shared-service-rpc-and-mcp-deployment-profiles-b17). This does not change the bound
browser selection or inspector cookie forwarding described below.

When a Make conversation has an embedded stand target (the `test` marker, then
the developed stand), non-delegated turns receive the Core preview MCP URL with
a signed token for the Make conversation itself and `previewSurface:
'make-preview'`. Role markers and the user's visible tab are separate state:
`stand_roles` changes markers only, while `stand_view {action:"focus", stand:N}`
atomically selects a single visible tab and makes it the test target. Its
`status` action returns the stored `tabs|split|grid` view, visible and active
stands, test target, browser route and saved window binding. The prompt repeats
that state as `USER VIEW`; for a separately navigated Chromium window the live
URL still comes from `mcp__browser__status`.

The prompt requires `browser_capabilities` first, recommends `screenshot` when
supported and `read` otherwise, and treats `make_preview_closed` as an unavailable
embedded executor. The selected embedded stand is authoritative even when an older
Reader is still bound.

`roles.window` is different: «Открыть в отдельном окне» creates or reuses a
Playwright Reader conversation, starts its headed Chromium and binds that Reader
through `make_browser_session`. The assistant-facing `stand_view {action:"focus", stand:N}`
performs the same server-side transition atomically: Core validates ownership and the
`playwright-reader.use` capability, opens or refocuses the stand URL in the reusable
`Make window · <conversation>` session, binds it to the Make chat, and Make persists
both the focused panel tab and `roles.window`. This is required for external frames
that cannot host the Make preview executor; changing only the `test` marker would
still end in `make_preview_closed`. While the window role exists, Make reports no
embedded browser target, so Core issues the Reader conversation token and uses
`previewSurface: 'chromium'`. An explicit `stand_roles` test change clears the
window role and returns subsequent turns to the embedded Make preview.

<a id="headed-windows-on-the-users-machine"></a>

### Headed windows on the user's machine

A hosted server runner has no display (`browser_windows_disabled`). The
agent-installed browser-runner publishes its port, token, version and installationPath
in `~/.sislexa/browser-window-runner.json` (mode 600). Headed dev/stand
processes do not publish this user-wide descriptor. Core's `MachineWindowRunners`
reads it through the agent using `telemetry.os.homePath`, requires the versioned
`~/.sislexa/browser-runner/<version>` path and a matching `.installed.json`,
and compares the version with `VC_BROWSER_WINDOW_RUNNER_VERSION` when configured.
Only then does it check authenticated `/v1/health` for `windows: true`.
Legacy port/token-only and dev descriptors are ignored, so they cannot suppress
official-runner preparation. See [descriptor ownership](../architecture.md#user-machine-browser-windows).
Core starts the Reader session on the server runner with
`upstream: {baseUrl: <runnerFacingBase>/internal/browser-window/<agentId>, token}`.
The server runner then forwards that session's start, commands and stop there, and
`makeBridge/machineWindowRunner.ts` relays them through the agent's loopback HTTP bridge
(per-process relay secret; 10 s and 5 MiB agent limits). Playwright Reader and Web Reader
keep one runner URL. The Make stand header starts the window with `POST /api/browser/:id/start {window}`; Core answers that request itself through the Playwright Reader proxy `intercept` when such a machine exists, otherwise forwards it. Caddy routes `/api/browser/<id>/start` to Core (`@browser_start`) before the direct Playwright Reader upstream, and `scripts/prod/deploy.sh` restarts Caddy after `compose up` when the mounted Caddyfile differs from the checkout: it is a single-file bind mount, `git checkout` replaces the inode, so neither `up` nor `caddy reload` sees the new file. Without such a machine the Make client falls back to its browser
popup; Make remembers `browser_windows_disabled` for 10 minutes only.

Core's `WindowPreparation` asks agents >= 0.26.0 for `browserWindow.ensure`
when discovery finds no healthy runner. `AgentRegistry` sends the correlated
`{t:'browserWindow.ensure', requestId, version, url}` command and accepts
`browserWindow.status` progress only from that request's machine; install phases,
ready/error, disconnect and the ten-minute timeout feed the same preparation state.
The release is configured centrally with
`VC_BROWSER_WINDOW_RUNNER_VERSION` and `VC_BROWSER_WINDOW_RUNNER_ARCHIVE_URL`;
without both values Core keeps the legacy Reader path. The agent owns installation,
Chrome for Testing and supervision; Core does not install through shell commands.
Selection prefers the stand machine (the REST caller can pass `window.machineId`),
then the user's `defaultAgentId`, then their single online desktop
(`darwin`, `win32` or `linux`). Explicit offline/foreign targets are never
silently redirected; unsupported agents/OS and `browserWindows: off` fall back.

Concurrent requests share one preparation per machine. Core retains its status in
memory and publishes owner-scoped `browser.window.status` frames. Authenticated
`GET /api/browser/window-status?machineId=...` returns the same status, or `idle`;
foreign machines return 404. REST start returns 202 with
`{status:'preparing',machineId,machineName,phase,percent}` and opens the requested
session automatically after ready, after rechecking ownership, capability and the
machine's announcement/health. A newer start or DELETE cancels the queued opening.
Both embedded and remote Reader modes use this flow. Caddy sends status polling
and DELETE to Core as well as start. Terminal preparation errors leave the next
start on the legacy Reader path. The existing `openStandWindow` Make RPC waits
for the same preparation before starting and binding its Reader session, preserving
its published `MakeStandWindow` response contract. Progress remains available via
WS/GET while that RPC waits. The REST/WS preparation types live in
`packages/shared/src/browserWindow.ts`.

Core's session subscribes each user's sockets to the preview relay and forwards
`preview.result` with its conversation ID. The Reader Core bridge preserves
the Make conversation ID on actions and translates relay disconnect/timeout
errors for Make into `make_preview_closed` with an instruction to open Make.

Browser binding is independent of machine selection. Make uses only an explicitly
configured conversation `execTarget` and `workdir`; no implicit project-machine
fallback is applied. Both Claude and Codex receive `toolOnly: true`. Core provides
scoped remote file tools and optional transfers to Make through owner raw-file
routes; `mcp/makeFiles.ts` enforces a 10 MiB limit and rejects traversal, symlinks
and protected paths. These target-project tools are independent of a paired donor.
A donor defaults to preview-only; after the user explicitly enables read-only files,
separate reference list/read tools derive the donor project and subproject from the
saved conversation pair and never expose a donor write operation. Attachment bytes are not forwarded as ordinary runner
attachments in Make turns. `makeBrowserSession` still verifies the linked chat's
owner, Reader kind and required capability before exposing browser tools.

### Stand window recovery

The Make bridge implements standWindowStatus and closeStandWindow RPCs. Both
validate the Make and Reader conversations for the caller; close also checks the
current binding and ownership of the previous Reader before restoring it.
Core passes persisted Make window intent as `window: { url }` in the authorized
Playwright model target. Reader uses it to restore headed mode after a runner
restart. This requires the paired Reader recovery implementation and runner
status probes; existing ordinary Reader targets remain unchanged.
Core's `standWindowStatus` sends a runner `status` command with an empty
incarnation and never starts a session. Only `state: ready` counts as live;
missing runner, missing state and command failures become `{ ready: false }`.
Opening updates `makeBrowserSessionId` only after a ready start; otherwise it
raises `browser_window_not_ready`. Closing first restores `previousSessionId`,
then tolerates a failed runner stop. A saved `roles.window` is therefore intent,
not proof that Chrome is still open.

For the `editor-preview-ui` lookup, see [the UI boundary](../ui.md#editor-preview-ui).
For the `shared-service` lookup, see [Reader recovery](playwright-reader.md#shared-service).
The installed Make 1.8.33 (`d36540d7`) and Reader 1.2.8 (`f70c70d5`), identified
by their `release-source.json`, do not establish the paired lifecycle-tool,
UI-liveness and one-retry behavior. Do not infer that behavior from this Core
merge alone; the Make owner must supply the tool and role-change notifications.

### Stand preview executor authentication

On inspector-enabled stand leases, Core serves
`/__sislexa/preview-inspector.js` through its authenticated Reader proxy.
After checking the lease owner and project membership, `StandProxy.forward`
passes the saved parent origin, request cookie and optional Authorization header
to `previewInspectorScript`; `server.ts` forwards those credentials in `app.inject`.
Lease HTTP and WebSocket admission accepts a Core session cookie or a full-access
API/session Bearer credential. Read-only API tokens are rejected even for GET
and upgrades. A thin-client backend can therefore authenticate without giving
the browser a Core token; stand cookies retain their lease namespace.
A non-2xx script response becomes an empty HTTP 502 instead of a JavaScript
response carrying an authorization error. See
[Dev stand access proxy](../server-internals.md#dev-stand-access-proxy)
for cookie isolation and injection rules.

## Historical release (2026-09-30)

Core закрепляет Web Reader 1.3.0 (`3a662223`, маршрут в каждом ответе и
`browser_capabilities`), его контракты 1.3.0 из того же коммита, Make 1.3.1
(`e43736e6`, `make_preview_link`, квоты 256 МБ на проект и 2 ГБ на пользователя,
поддержка длинного подписанного URL предпросмотра), core-ui 1.4.8 и Desktop 1.0.11
(выбор браузера и строка маршрута). Образы по умолчанию в `docker-compose.yml`: `webreader-api` и
`make-api` на этих коммитах, `llm-runner` на `849f1397` (0.3.6). Запись llm-runner в
`deploy/tools.lock.json` остаётся на пакете, закреплённом манифестом S3.

`SISLEXA_BROWSER_RUNNER_MACHINE` и `SISLEXA_BROWSER_RUNNER_IP` передаются сервису
`reader`; прод-оверлей `deploy/compose.components.yml` задаёт «Prod 89.125.68.35» и
`89.125.68.35`. Сквозная проверка — `remote.integration.test.ts`, сценарий Make в трёх
режимах встраивания.

## Preview evidence in Studio

The Core trust route classifies `make_preview_link` as `make-preview`.
In Make conversations, a sent `builtin.mode.preview` block or a browser or
preview tool stage also selects this context. Preview classification takes
precedence over order tools in a mixed turn. Unclassified Make evidence
stays separate from `make-order`. This classification runs when a trust
report is read and does not open a browser.

## Signed preview URL routing

`make_preview_link` signs a UUID conversation ID and expiry into the `/p/<token>/`
path. The resulting token exceeds Fastify's 100-character route-parameter default.
Core's `/p/*` proxy and the standalone Make `/p/:token/*` route both allow parameters
up to 1024 characters; longer parameters still return HTTP 414. A release must update
both services before browser engines can read a project's own preview.
