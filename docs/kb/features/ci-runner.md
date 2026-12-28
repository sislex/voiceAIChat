---
updated: 2026-12-25
checked: a7cbda58d
id: ci-runner
title: CI-раннер канбана (Авто-подготовка окружения для таска)
kind: feature
areas:
  - packages/shared/src/ci.ts
  - packages/shared/src/merge.ts
  - packages/shared/src/projects.ts
  - packages/shared/src/protocol.ts
  - apps/server/src/kanban
  - apps/server/src/kanbanBridge
  - packages/shared/src/temporaryResources.ts
  - apps/server/src/mcp/runProcesses.ts
  - apps/server/src/automationClient.ts
  - apps/automation-runner/src
  - packages/shared/src/automation.ts
  - docs/automation-runner.md
  - Dockerfile
  - docker-compose.yml
  - scripts/affected-check.mjs
  - apps/server/src/kb/codeUpdate.ts
  - apps/server/src/kb/autoContext.ts
  - apps/server/src/kb/kbMcp.ts
  - packages/shared/src/kbGaps.ts
  - apps/server/src/server.ts
  - apps/server/src/mcp/remoteBashMcp.ts
  - apps/server/src/db/schema.ts
  - apps/server/src/db/database.ts
  - apps/server/src/agents/registry.ts
  - packages/shared/src/agentProtocol.ts
  - apps/server/src/db/repos/ci.ts
symbols:
  - createCiRunManager
  - clarifyBudget
  - CiInteraction
  - AgentCommandExecutor
  - createCiModelHooks
  - registerCiCommandsMcp
  - CiRunManager
  - classifyCiInfraFailure
  - killProcessTree
  - killCliChild
  - kbUsageRunReport
  - kbUsageTaskReport
  - kbUsageRunGaps
  - parseKbGaps
protocols:
  - ci-rest-v1
aliases:
  - CI
  - CI-раннер
  - воркфлоу задачи
  - в очередь
related:
  - protocol
  - machines
  - llm
  - kb-usage
packages:
  - shared
  - server
  - ui
---

# CI-раннер канбана

## Release tools in project conversations

When Core connects to a remote Kanban URL, the server creates a `ReleaseBridge`.
The KB MCP server registers release tools with the project context and this
bridge. In an operator conversation it also passes the operator guard to
the release tools and checks confirmation before triggering `deploy_prod`.
Operator actions have a separate `operator_journal` table. The production
host agent is selected by `VC_OPERATOR_PROD_AGENT_ID`.

## Operator handoff boundary (SK-115)

Core's AgentRegistry dispatches and correlates operator switches; task export,
import, pausing and continuation belong to the Kanban owner. The Core switch
route does not create a new model run. See [the wire boundary](../protocol.md#operator-handoff).

Area review since `8c8ce466` found three earlier net changes: model-price seed
rows, the pinned Kanban Compose image, and the additive widget-confirmation
expiry message/type registry. These do not change Core CI stage selection.
The shared protocol sends optional `expiresAt` on confirmation requests and
`widget.action.expired` on timeout; a timeout is not user rejection.

## Shared Codex catalog

`ciModelKnown` in `packages/shared/src/ci.ts` uses `CODEX_MODELS`; it now
recognizes GPT-6.2 Sol/Astra and GPT-6.1 Terra and rejects GPT-5.5. The shared
price estimator includes GPT-6.3 Astra without adding it to that catalog.
This changes the Core contract only; execution hooks and owner UI artifact
publication remain in their separate repositories. See [model catalog](../llm.md).

## Current Core boundary

SA-34's shared-registry change is confined to media.result failure decoding:
allowlisted media codes survive, while private agent error text is masked.
It does not change CI exec correlation, workflow stages or reconnect handling.
See [machine media access](../machines.md#remote-screen-and-browser).

CI machine commands use the same live registry as interactive exec. Registered
agent sockets are probed every 15 seconds with a 45-second pong deadline
(`VC_AGENT_PONG_TIMEOUT_MS`); incoming messages refresh that deadline.
A heartbeat failure removes the machine from the registry before terminating
the socket. Running commands retain their execId for 30 seconds
(`VC_AGENT_EXEC_RECONNECT_GRACE_MS`) so a returning agent can continue their
stream; Core does not resend exec.start or replay lost output. The remote-machines
proxy monitors both legs. A delayed close from a replaced socket cannot
unregister its successor or reject the successor's commands.
This transport recovery does not replay a rejected CI command, choose a workflow
stage or recreate a preview/tunnel after reconnect. Those orchestration decisions
remain in Kanban; the socket-identity guard only prevents an older connection's
late close or messages from disrupting work already assigned to its successor.
See [agent lifecycle](../machines.md#подключение-и-жизненный-цикл).

The area review from `af34333a4` also includes the Kanban Compose image pin in
`475f8264d`. That diff changes only the default image reference; owner workflow
behavior cannot be inferred from the image hash alone.

Core's shared `AgentRegistry.onChange` boundary logs both synchronous subscriber
exceptions and rejected promises. A failing async machine-list subscriber no
longer escapes as an unhandled rejection. This change does not modify CI stage
selection or Kanban orchestration; see [agent lifecycle](../machines.md#подключение-и-жизненный-цикл).

Core retains `packages/shared/src/ci.ts`, SQL tables, CI readers and workspace /
log support in `db/repos/ci.ts`, Automation Runner and the machine/MCP/KB ports.
Workflow mutation methods were removed; fixture-only writers now live in
`apps/server/src/test/seed.ts`, which awaits database readiness and enters the
same port lane on SQLite and Postgres. `getCiRunLog` is no longer a Core
repository method.
The Core Docker build retries transient npm archive downloads three times with
10–60 second backoff. This changes image preparation, not CI stage selection.
Execution hooks and cleanup managers
run in Kanban; `/api/ci` and `/mcp/ci-commands` are proxied through Core.

The [ownership map](../projects.md#kanban-implementation-ownership) explains
extracted paths in the retained detailed sections below. Manager and UI paths
are owner migration references, not local Core implementations.

## Remote task-runtime mirror diagnostics

Kanban's `apps/server/src/ci/remoteRuntime.ts` bundles the pinned
`@sislexa/task-runtime` 0.1.1 and supplies `checkoutWithMirror` with a process
runner. For Git children the runner streams stderr, retains its last 16,000
characters, and rejects on `close` with both `exitCode` and `gitOutput`.
`networkGit` classifies retryable clone/fetch failures from that `gitOutput`;
an error containing only `command_exit_<code>` loses the diagnostic phrase and
therefore cannot trigger the bounded network retry.

The package emits `mirror_lock_wait` after lock acquisition finds an existing
mirror lock. The shared `checkoutWithMirror` default can wait up to 15 minutes,
but Kanban's `remoteRuntimeCommand('checkout')` adapter passes `waitMs: 0`.
Therefore a live foreign lock is left intact and the checkout immediately falls
back to a full-history clone from origin instead of holding the preparation step.
The marker establishes contention only; it is not evidence of a leaked lock.

The owner regression injects one Git disconnect, then delegates the successful
attempt to a real local Git clone and verifies the checkout and released lock. A
former fake-success fixture created no checkout, so the following
`git remote set-url` ran with a nonexistent working directory and failed with
`ENOENT`. The call chain is Kanban `ci/runManager.ts` → `ci/remoteRuntime.ts` →
`@sislexa/task-runtime` `warm-workspace.ts`. Owner details live in
`kanban:ci-qa-merge.md`; Core retains only this integration boundary.

For supervised remote execution, Core's machine MCP adapter passes the command
through `processCommand` before `registry.exec`; the helper serializes the original
script, working directory, environment, timeout and process scope into the process
supervisor request. Repository preparation chooses the checkout operation in the
Kanban-owned `remoteRuntimeCommand('checkout')` layer described above. The
additional dependency-runtime loader and its compression budget are owner
implementation details and cannot be established from the extracted Core source.

Kanban CI command slots use a separate streaming path. `AgentCommandExecutor` in
Kanban's `ci/executor.ts` calls `buildShellCommand` to include the requested working
directory and exported environment, then passes that complete shell command,
`agentId` and `timeoutMs` to `machines.execStream`. The standalone `HttpKanbanCore`
adapter sends the same values with `stream: true` to Core's
`INTERNAL_KANBAN_EXEC_STREAM_PATH` through `execOverHttp`; command output arrives as
NDJSON chunks followed by one result record.

An `exec-stream: HTTP 413` message is a transport rejection, not command output or
a test/KB-check result. Core's `internal/execStream.ts` creates the error when the
HTTP response status is not 200, before parsing the NDJSON result. Diagnose the
HTTP request/body limit on the Core boundary separately from the shell command's
exit status.

## Portable stand and Core check selection

The Core compatibility planner in `scripts/affected-check.mjs` treats `.stand/`
paths as local state with no affected packages. The portable stand lifecycle is
implemented by `scripts/stand.mjs`; it is separate from Kanban's task workspace
preparation and workflow execution. Core keeps the existing CI readers and ports;
this exclusion does not change stage selection or retry policy in Kanban.

## Development preview (CHAT-447)

Development preview is independent of the committed feature-preview lifecycle. Settings live in shared `developmentPreview.ts`; task GET/PUT CI returns `developmentPreview` alongside `browserCheck`. Legacy rows keep preview disabled and normalize the browser failure policy to `continue`. Both settings are stored in the existing `ci_task_browser_checks.check_json` document.

`DevelopmentPreviewManager` registers the active model-work identity, publishes lifecycle snapshots into the persisted realtime system log, and exposes `preview_start/status/logs/restart/stop` through the run-scoped CI MCP broker. Model-work receives the selected application, startup route, readiness, exact URL when available, and failure policy. Failed preview/browser checks receive a bounded repair turn; `continue` accepts model-work with warning, while `block` rejects successful completion. For a Reader-backed browser check, missing durable evidence causes one retry against the exact configured target before the hook returns `browser_check:<status>`; a blocking preview failure is reported uniformly as `browser_check:blocked`. The model's final text cannot supply passing evidence. Finishing model-work stops the environment and revokes its grant.

The manager persists handles without credentials in `development-previews.json`, serializes mutations, aborts startup before stop, reconciles active entries on restart, and retries cleanup through a 30-second collector. TTL is capped at two hours. This collector manages known persisted entries; it does not scan unrelated Docker resources.

Default core previews build `@voicechat/web` from the sanitized source snapshot in a separate network-disabled build service, then serve `apps/web/dist` through `VC_WEB_DIR`. Browser-only checks also enforce the selected continue/block policy through the trusted browser adapter after bounded repair turns.

Current limits: scoped generation supports Claude only; Codex is deliberately rejected until a verified tool-free invocation exists. Browser verification still requires the model to open the exact task URL first. The runtime uses an operator-pinned dependency image; dependency changes requiring a new image are not rebuilt automatically.

Readiness-трассировка preview распределена по тестам shared, server, llm-runner и реальному Docker integration test. Обязательные сценарии помечены точными регистрозависимыми идентификаторами `@testCase TC-API-01`, `TC-INT-01`…`TC-INT-05`, `TC-NEG-01`…`TC-NEG-02` и `TC-E2E-01`…`TC-E2E-02` непосредственно рядом с воспроизводящими их тестами. Эти маркеры являются источником automation links для текущего SHA; успешный readiness-гейт требует полного покрытия automatable-кейсов, прохождения настроенных test stages и отсутствия блокеров. Источники сценариев — `apps/server/src/ci/developmentPreview.test.ts`, `apps/server/src/ci/developmentPreviewDocker.integration.test.ts`, `apps/server/src/ci/modelHooks.test.ts`, `apps/server/src/db/database.ci.test.ts`, `apps/llm-runner/src/previewGrants.test.ts` и `packages/shared/src/developmentPreview.test.ts`.

Выполнение переиспользуемых серверных команд вокруг работы модели обычным действием
«В очередь» на карточке задачи: команды слота **до** → работа модели → команды
слота **после** → резюме модели. Один **ран** с общим статусом, единой лентой,
потоковым логом, метриками длительности, fix-loop и диагностической консолью.

`GET /api/ci/runs/:runId/log` отдаёт **хвост** лога (`CI_RUN_LOG_TAIL_LINES` = 5000
строк, потолок явного `?limit=` — 20 000). Прежде метод собирал в память все
строки рана: у длинного рана это сотни тысяч записей, и сериализация ответа
убивала процесс целиком — `FATAL ERROR: Reached heap limit` в
`StreamBase::Writev`, контейнер уходил в цикл рестартов (прод, 2026-09-05).
Лента показывает конец лога и дописывает новые строки по WS, поэтому хвост
закрывает её потребность.

## Выбор этапов процесса InProgress

Во вкладке «Настройки» задачи `CiTaskSettings` показывает четыре независимо
переключаемых этапа в каноническом порядке: `before_model` («Подготовка»),
`model_work` («Работа модели»), `after_model` («Финальные команды») и
`summary` («Резюме модели»). Источник порядка и подписей —
`CI_PROCESS_STAGES` и `CI_PROCESS_STAGE_LABELS` в
`packages/shared/src/ci.ts`. При отсутствии сохранённой настройки включены все
этапы. После изменения появляется отдельная кнопка «Сохранить этапы»; ошибка
сохранения остаётся видимой и не лишает возможности повторить запрос.

Выбор принадлежит задаче и хранится JSON-массивом в
`ci_task_process_stages.stages_json`; внешнего ключа достаточно для каскадного
удаления вместе с задачей. GET task CI возвращает `enabledStages`, PUT принимает
его независимо от конфигурации команд. Сервер нормализует вход: удаляет
неизвестные и повторные значения и восстанавливает канонический порядок; битая
строка чтения безопасно означает полный набор. Поэтому конфигурация
восстанавливается после перезагрузки страницы. Источники контракта и хранения —
`apps/server/src/routes/ci.ts`, `apps/server/src/db/database.ts` и
`apps/server/src/db/schema.ts`.

На запуске и продолжении development-рана `CiRunManager` читает сохранённый
набор и создаёт обработку только для включённых этапов. Отключённая подготовка
пропускает команды слота и связанные системные проверки рабочей директории;
отключённая работа модели не создаёт модельный ход; отключённые финальные команды
не запускают слот `after_model`; отключённое резюме не вызывает модель резюме.
Расчёт общего прогресса учитывает тот же набор. Фильтрация не переставляет этапы:
оставшиеся выполняются в их прежнем относительном порядке. Источник поведения —
`apps/server/src/ci/runManager.ts`.

## Браузерная проверка результата на стадии разработки

Задача может потребовать, чтобы модель проверила результат в браузере. Настройка
живёт у задачи и хранится в `ci_task_browser_checks.check_json`: режим
(`off` | `chromium` | `user_panel`), порт dev-сервера и стартовый путь. Контракт,
нормализация и сборка адреса — `CiBrowserCheck`, `normalizeCiBrowserCheck` и
`ciBrowserCheckUrl` в `packages/shared/src/ci.ts`; битая строка в БД означает
«проверок нет», а не отказ запустить ран. GET и PUT
`/api/projects/:id/tasks/:taskId/ci` отдают и принимают её полем `browserCheck`
рядом с `enabledStages`.

Инструменты `mcp__browser__*` появляются у хода работы модели **только** при
выбранном режиме: `withBrowserTools` в `apps/server/src/ci/modelHooks.ts`
регистрирует токен хода в `previewToolBroker` и добавляет `previewMcpUrl` с
`previewSurface`. Причина не в экономии токенов: ход рана идёт без открытой
панели пользователя, и в режиме `off` каждое действие упиралось бы в таймаут
relay. В фазе плана браузер не подключается — проверять там нечего.

`previewSurface` (`packages/shared/src/llm.ts`) выбирает и текст системного
хинта, и allow-list: при `chromium` `claudeArgs` автоодобряет ещё
`screenshot`, `errors`, `wait`, `console`, `network`, `scroll`, `press`,
`hover`, `set`, `a11y`, `back`, `forward` — без этого инструмент объявлен, но
каждый вызов ждёт неполученного разрешения, и снаружи это выглядит как «модель
не стала смотреть страницу».

Кадры проверки лежат файлами: `screenshot` в режиме `chromium` дополнительно
пишет PNG в `<dataDir>/ci-browser-shots/<runId>/<n>.png`
(`apps/server/src/browser/checkShots.ts`) и добавляет в лог активного рана
системную строку со ссылкой `GET /api/ci/runs/:runId/browser-shots/:name`
(`REST.ciRunBrowserShot`, роут — в `routes/browserShots.ts`, доступ решает `getCiRun`,
имя обязано быть номером). Base64 в лог не кладётся: лента реплеится целиком
после каждого reconnect. `RunFeed` recognizes the exact screenshot log marker and
loads the PNG on demand through the authenticated CI bridge. The image links to
a full-size Blob URL, revoked when its log component unmounts. Cleanup
идёт при старте и раз в сутки: каталоги исчезнувших ранов удаляются сразу,
остальные — через 7 дней (снимки вердикта QA живут 30, но их по одному на ран).

Нет активного рана или текущего шага — кадр просто не логируется: модель уже
получила его в ответе инструмента, а «сиротская» строка ленте не нужна.

Перед новым development-раном сессия браузерной проверки задачи гасится хуком
`resetBrowserCheck` (`runManager.ts` → `browserRunner.stop('task-<taskId>')`).
Сброс стоит на старте, а не в конце прошлого рана, чтобы работать и после
падения сервера; профиль Chromium остаётся в томе, поэтому входы на
проверяемом сайте переживают сброс.

### Обязательное свидетельство browser-check

`model_work` один раз фиксирует настройку браузерной проверки задачи. Функции
`ciBrowserCheckPrompt` и `ciBrowserCheckUrl` из `packages/shared/src/ci.ts`
передают в development точный URL назначенной машины с портом и hash-маршрутом,
в том числе при переходе от одобренного плана. Промпт требует поднять
dev-окружение и проверить ширины 1440, 1024, 390 и 320 px. Для Chromium в
allow-list Claude CLI добавлены `viewport` и `evaluate`, поэтому обязательные
проверки не ждут интерактивного разрешения.

Подписанный turn-токен связывает наблюдения Reader с пользователем, разговором,
раном, текущим шагом `model_work` и точным целевым URL
(`packages/web-reader-contracts/src/turnToken.ts`). MCP записывает только
фактически завершившиеся browser-действия через
`ReaderCore.logBrowserEvidence`; если ответ инструмента не содержит URL или
viewport, сборщик запрашивает состояние доверенной browser-сессии, а не считает
запрошенный адрес фактически открытым. Core дополнительно проверяет доступ к
рану, автора, разговор и то, что указанный шаг ещё выполняется. В
`browser.observed` сохраняются только вид действия, успех, совпадение с целью и
ширина; содержимое страницы, введённые значения, сырые ошибки и секреты
отбрасываются. Реализация проходит через
`apps/web-reader/src/mcp/previewMcp.ts`,
`apps/server/src/readerBridge/localCore.ts` и
`apps/server/src/db/repos/ci.ts`.

Перед успешным завершением хук оценивает durable-события только своего шага:
нужно открыть точный URL, выполнить клавиатурное и интерактивное действие, а на
каждой обязательной ширине — `read`, `a11y`, `styles`, `evaluate`,
`errors`, `console`, `network` и `screenshot`. Текст модели и строки лога
не являются доказательством; новый retry-шаг не переиспользует наблюдения
старого. Итог сохраняется событием `browser.checked` и показывается в ленте.
Неполный набор даёт `browser_check:blocked`, а недоступность сессии, транспорта
или Reader — `browser_check:infrastructure_error`; шаг и ран остаются
`failed`, конкретная причина сохраняется в outcome/progress, последующие
команды не запускаются.

Этот gate подтверждает минимальный набор выполненных инструментальных действий,
но не отсутствие дефектов. Сценарные результаты, визуальная оценка и исправление
находок по-прежнему требуют содержательного анализа; один HTTP 200 dev-сервера
не считается браузерным свидетельством.

## Защита диска и очистка development-рана

### temporary-cleanup: process registry (SK-93)

Core's `apps/server/src/mcp/runProcesses.ts` stores
`<task>/.process-<runId>` as a versioned JSON process registry, not a TMPDIR.
It groups command scopes with stage, cwd and deadline, recording process
PID/PGID, parent PID, start identity, working directory and listening TCP ports.
The helper refreshes snapshots while supervising a command; a retained registry
is evidence to validate against live processes, not proof that they still run.
The file uses locking and refuses symlink opens. Its format and sweep options
are defined in that source rather than by the temporary-resource directory
registry described below.

Cleanup verifies PID, start time and PGID before signalling. It sends SIGTERM,
waits up to ten seconds by default, then sends SIGKILL to survivors. Core's
`ProcessScope` and `stopTaskProcessesCommand` options accept
`terminationGraceMs`; the Python helper defaults it to 10000. The real-process
regression uses 200 ms, records receipt of SIGTERM and verifies exit by SIGKILL.
A whole group is
signalled only when all its members are owned; shared groups use individual
PIDs. A sweep without a run filter also discovers unregistered processes by cwd
inside the canonical task root. With `expiredOnly`, unexpired registrations
are protected and unregistered processes must exceed `maxAgeMs` (30 minutes by
default). The helper excludes itself and its ancestors, and can check root
device/inode identity. It does not query task status or active runs: the caller
must establish that cleanup is allowed. Sweep records go to the task-local
`.process-cleanup.log`; this alone is not a machine-journal integration.

Gradle uses the isolated `<task>/.gradle-<runId>` home. Environment defaults disable
the Gradle daemon and select in-process Kotlin compilation; the helper does not
rewrite commands to append a literal `--no-daemon`. Cleanup finds task-local
`gradlew` wrappers and invokes `--stop` only with existing isolated homes.
Recorded ports support ownership diagnostics; this Core helper does not allocate
ports or independently stop foreign port owners.

The [LLM execution section](../llm.md#kanban-run-process-ownership-sk-93) describes
the Core MCP boundary and retention between model commands. Real process
fixtures in `apps/server/src/mcp/runProcesses.test.ts` cover command completion,
retention followed by sweep, cancellation, cwd orphan discovery, age filtering,
PID identity, Gradle defaults and ordered SIGTERM-to-SIGKILL escalation. Automatic stage/card
lifecycle admission belongs to the external `sislexa-kanban` repository.

### Temporary directory resource lifecycle

Перед системным bootstrap нового development-рана `CiRunManager` проверяет свободное
место рабочей файловой системы через `df -Pk .`. По умолчанию требуется не меньше
1 ГиБ: если значение не удалось определить или места меньше порога, ран завершается
до clone и команд подготовки с понятным сообщением в технической ленте. Порог
инъектируется как `minRunFreeDiskKb` для тестов; рабочая политика и порядок проверки
заданы в `apps/server/src/ci/runManager.ts`.

Temporary cleanup is implemented by `apps/server/src/cleanup/{store,service,remote,module}.ts`.
It belongs to the kanban cluster and uses its `KanbanMachines` port; the architecture
boundary test includes cleanup sources in the same dependency checks.
It registers three categories before application creation: process/test temporary
directories (passed as TMPDIR/TMP/TEMP), merge worktrees, and task environments.
The server-side `temporary-resources.json` stores machine, canonical root/path,
owner, resource generation and inode identity, Git registration, consumers, state
and attempts outside the removable tree. Creation intent is persisted first;
existing paths or interrupted ownership confirmation are retained, not adopted by name.

A successful owner's resource is eligible only after actual executor settlement,
saved run results, no active CI/merge/QA/preview consumers, and fresh machine checks.
A task environment additionally requires an existing closed task. Missing tasks,
decision-required merge owners and unknown process state are not completion proof.
Run logs/reports stay in the database. Before removal the helper copies top-level
`test-results`, `playwright-report`, `coverage`, `artifacts`, `logs`, `reports`,
`*.log` and `*.junit.xml` into
`<registered-root>/.voicechat-cleanup-results/<resource-id>`, verifies hashes and
refuses conflicting or unsupported archive entries. The journal retains that
archive path. A failed archive leaves the resource intact; Git untracked files
still block deletion even when their name resembles an artifact.

`VC_TEMP_DIAGNOSTIC_RETENTION_MS` defaults to 604800000 (7 days), accepts a
nonnegative safe integer, and expires at `finishedAt + retention <= now`.
Failed, cancelled and interrupted owners use this period. Success needs no delay;
expiry never overrides activity, ownership or Git checks.
`VC_TEMP_CLEANUP_INTERVAL_MS` defaults to 60000, accepts an integer >=1000.
Invalid settings fail startup. The same cycle runs after executor settlement,
at startup and periodically, so offline resources are retried after reconnect.
Unknown/partial deletion remains pending; already absent directories free zero
reported bytes. Unknown sizes/freed bytes are null, never estimated.

All service instances must share the data directory. A filesystem lock covers
the final evidence re-check, deletion, registration and acquisition of persistent
task consumers. A sweep inspects candidates **without** the lock and retakes the
decision under it, because every task-scoped mutation registers a consumer under
that same lock: holding it across remote inspection of all resources made
`POST /api/projects/:id/tasks/:taskId/chat`, CI `retry`/`discard-and-retry` and
preview mutations wait out the whole sweep (~100 s observed in production) and
then fail with `cleanup_or_consumer_busy`. The registry is rewritten and fsynced
in full on every change, so the attempt journal keeps only the last 100 attempts
per task — exactly what the snapshot API shows. A busy registry answers HTTP 503
with `retry-after`, not 500.
CI restart/console, merge execution, preview operations and task/run mutation HTTP
handlers participate. A dead local lock/consumer is recoverable only after the OS
proves its PID absent; foreign hosts, PID reuse and interrupted lock recovery are
conservative barriers requiring inspection. The lock is not stolen on timeout.
The agent additionally excludes other exec/PTY and filesystem operations while an
admitted removal runs; old agents cannot satisfy the deletion handshake.
Machine checks require Python 3, lsof and descriptor-relative no-follow operations;
unsupported platforms/tools defer cleanup. Current machine path policy is checked.

Dirty/staged/untracked Git work, ignored files outside node_modules or the verified
artifact archive set, unpublished commits (including refs and recoverable reflogs),
unknown origin publication, explicit Git worktree locks,
nested repositories/mounts, hardlinks, special files, SQLite/database files,
`.voicechat-permanent` and `.generated_images` block recursive removal.
Permanent shared merge clones, chat workspaces and unrelated /tmp files are excluded.
Legacy task repository records are shown as unconfirmed and retained.
Age-only npm-cache deletion and terminal-status node_modules removal are disabled;
shared npm caches remain reusable.

`GET /api/projects/:projectId/tasks/:taskId/temporary-resources` applies existing
task access checks and returns candidates plus recent attempts. It only inspects;
there is no API accepting a path to delete. MergePanel's temporary-resource view
shows loading, errors/retry, empty results, machine/path/owner/category, size or
measurement reason, retention, blockers and the journal; repository events and
reconnect refresh it. Attempts include time, reason, outcome, error and measured
freed bytes (subtracting newly archived data); run history remains accessible.

Tests in `cleanup/*.test.ts`, `agent/src/cleanupAdmission.test.ts` and
`TemporaryResources.dom.test.tsx` cover TC-01–TC-08; the MergePanel story
`TemporaryResourceReview` covers offline/unknown-size/journal presentation.
Development Brief regressions TC-09–TC-11 are documented in the existing
[task preparation section](task-preparation.md#developmentreadiness-и-readiness-гейт).

The QA panels browser suite must also finish its asynchronous teardown before
Vitest exits. Its `afterAll` has an explicit 120-second timeout and settles both
browser shutdown and Storybook process-group termination even when either cleanup
fails; after all cleanup attempts settle, a real failure is rethrown. Regression
coverage in `qaPanels.browser.test.ts` verifies both complete waiting and failure
propagation. The acceptance check is the full `npm run gate:fast` exit code, not
only the preceding count of passed assertions.

## Восстановление рабочей копии после отмены

После штатной отмены development-рана `CiRunManager` сначала дожидается остановки
исполнителя, а затем best-effort возвращает сохранённый checkout в чистое состояние
командами `git reset --hard HEAD` и `git clean -fdx`. До завершения этой очистки
запись отменённого рана остаётся в `active` вместе с путём рабочей директории и
удерживает барьер checkout, поэтому следующий ран задачи не начинает подготовку на
той же копии. Успех и неуспех сброса фиксируются системными событиями
`workspace.reset_after_cancel` и `workspace.reset_after_cancel_failed`; ошибка
очистки не меняет терминальный статус `cancelled`. Источник поведения —
`apps/server/src/ci/runManager.ts`.

Если автоматический сброс завершился ненулевым кодом, в последний шаг отменённого
рана добавляется системная подсказка воспользоваться действием «Сбросить рабочую
копию». Следующий полный ран при подготовке обнаруживает локальные изменения и
завершается с кодом 66; сообщение связывает dirty checkout с возможной предыдущей
отменой, а техническая лента показывает опасное действие сброса с подтверждением
удаления незакоммиченных и неотслеживаемых файлов. UI находится в
`packages/ui/src/components/ci/RunFeed.tsx`.

Ручной сброс доступен только владельцу проекта и только для упавшего на коде 66
рана, когда у задачи нет другого активного запуска. Сервер использует сохранённый
`ci_workspace.path`, выполняет тот же reset/clean на закреплённой машине, записывает
пользовательское событие `workspace.discarded` и после успеха запускает новый полный
ран. Неуспешный сброс оставляет исходный failed-ран и возвращает ошибку без нового
запуска. Реализация — `discardChangesAndRetry` в
`apps/server/src/ci/runManager.ts`.

Заменил Feature Run полностью: UI, маршруты, координатор, контракт `features:*` и
таблицы `features`/`feature_events`/`agent_tasks`/`feature_deployments`/`repository_slots`
удалены (миграция сносит их при старте). Корень рабочих копий — `project_machines.repos_root`.

## Отдельный Automation Runner

`@voicechat/automation-runner` — внутренний Fastify execution-plane для durable-задач
подготовки, разработки, Component QA, интеграционных и автоматических тестов и merge.
Общий Automation Protocol v1, типы снимка, состояния, результаты и пути API находятся
в `packages/shared/src/automation.ts`. Все `/v1/*` требуют единого Bearer-токена.
Основной сервер обращается к сервису только через `AutomationClient`
(`apps/server/src/automationClient.ts`), который сохраняет HTTP-статус и код ошибки
для политики повторной доставки.

`AutomationStore` хранит неизменяемый снимок задания, состояние, терминальный
результат, паузы и упорядоченные события в SQLite WAL. Уникальный
`idempotencyKey` превращает повторный `POST /v1/jobs` в чтение того же задания;
позиция события монотонна внутри задания, а `eventId` стабилен, поэтому сервер
может реплеить события через `GET /v1/jobs/:id/events?after=<position>`.
Ответ на паузу принимается один раз и возвращает задание в очередь. При открытии
БД незавершённые состояния `running` и `cancelling` переводятся в `queued`;
паузы и терминальные состояния сохраняются.

`DurableQueue` выбирает queued-задания FIFO с настраиваемой конкуренцией.
Отмена queued или paused задания сразу фиксирует `cancelled`; активная отмена
переходит через `cancelling`, посылает cooperative cancel и после grace-периода
вызывает force cancel. Поздний ответ исполнителя не может перезаписать отмену:
он записывается как `executor.late_result`, а итог остаётся `cancelled`.
Детали реализации и маршруты — в `apps/automation-runner/src/server.ts`,
`store.ts` и `queue.ts`.

В Docker это отдельный target `automation-runner-runtime` и внутренний Compose-
сервис на порту 8800 без публикации порта хоста. SQLite лежит в постоянном томе
`vc-automation-data`; healthcheck тоже аутентифицирован и сообщает только размеры
очереди и доступность Machine Execution/LLM Runner. Точка входа сейчас намеренно
fail-closed: production-`AutomationExecutor` завершает задания ошибкой
`executor_adapter_not_configured`. Реальные адаптеры стадий через
`MachineExecutionPort` и `LlmRunnerPort`, а также серверные transactional outbox,
reconciliation/realtime и финальные бизнес-переходы в этом срезе не подключены.

## Модель данных

Таблицы `ci_*` в `db/schema.ts`: `ci_commands` (справочник, soft-delete,
версия текста, `is_test` — команда-проверка), `ci_slot_commands` (привязка к слоту для проекта/задачи с
наследованием), `ci_runs`, `ci_run_steps` (kind: command/model_work/model_command/
model_summary, `parent_step_id` для вложенных вызовов), `ci_run_logs` (монотонный
`seq` для реплея после reconnect; `ci_runs.llm_provider/llm_model` фиксируют выбор модели),
`ci_run_usage` (расход модели по ходам — см. «Отчёт по задаче»), `ci_fix_attempts`, `ci_workspaces`,
`ci_command_suggestions` (группировка по причине), `ci_events` (аудит),
`ci_stage_llm_configs` (переопределения executor/provider/model этапа для проекта или задачи),
`ci_stage_runs` (самостоятельное выполнение этапа со снимком LLM, статусом, длительностью и итогом),
`ci_settings` (единственная строка глобальных настроек; `stage_models` — legacy JSON «модель по стадии
рана», пустая колонка = дефолты кода). CI-поля проекта (`ci_base_branch`,
`ci_branch_template`, `ci_reuse_strategy`, `ci_exec_auth_ref`) добавляются в
`migrate()`. Доступ — по членству проекта; CI-админ = владелец проекта.

## Причина терминального результата

Человекочитаемая причина терминального результата хранится в `ci_runs.error` и
входит в полные данные `CiRun` и карточную сводку `CiRunSummary`; источники
контракта и хранения — `packages/shared/src/ci.ts`, `apps/server/src/db/schema.ts`
и `apps/server/src/db/database.ts`. Прямой перевод в `failed` без текста на уровне
БД получает безопасную общую причину, поэтому даже обходной путь финализации не
оставляет API с пустой ошибкой. `CiRunManager.finalize` предпочитает переданную
конкретную причину, затем уже сохранённую ошибку, затем название последнего
упавшего или timeout-шага и только после этого общий текст. Для отмены без ранее
записанной диагностики сохраняется причина отмены пользователем.

Сбои до первого шага получают конкретную диагностику там, где она известна:
удалённые проект или задача, отсутствие выбранной машины, недоступная/offline-
машина и защитный отказ до bootstrap. При восстановлении после рестарта уже
начатый ран переводится в `interrupted` с причиной перезапуска сервера; ещё не
начатый queued-ран остаётся в очереди. Это поведение задают
`apps/server/src/ci/runManager.ts` и reconciliation в
`apps/server/src/db/database.ts`.

Лента `packages/ui/src/components/ci/RunFeed.tsx` у терминального рана без шагов
показывает `error` в состоянии «Ран завершился до первого шага» вместо обычного
ожидания первого шага. Сервер включает ту же причину в `CiRunSummary`, store не
теряет её при обновлениях, а `packages/ui/src/components/kanban/TaskCard.tsx`
показывает короткий текст в CI-блоке карточки для любого результата кроме
`success`. Поэтому причину видно после REST/reconnect и без доступа к контейнерным
логам.

## Предложения улучшений после development-рана

Финализация каждого терминального development-рана после сохранения результата и
события `run.finished` запускает синхронный best-effort анализ в
`apps/server/src/ci/runManager.ts`. Анализатор рассматривает шаги со статусом
`failed`, `timeout` или `cancelled`, шаги с `fixedByModel` и повторные попытки; для
неуспешного рана без диагностического шага создаёт предложение уровня рана. Чистый
успешный ран без этих признаков предложения не создаёт. Вызов обёрнут в `try/catch`:
его сбой не меняет итог рана, не скрывает исходную ошибку и не блокирует дальнейший
workflow; отдельного авто-рана или цикла самоанализа он не запускает.

Контракт `TaskImprovement` и статусы `new`, `accepted`, `rejected`, `implemented`
описаны в `packages/shared/src/ci.ts`. Записи хранятся отдельно от технических логов
в `task_improvements` и связаны с project/task, последним run и при наличии — step.
Устойчивость внутри задачи задаёт уникальная пара `(task_id, fingerprint)`:
повторное наблюдение обновляет связь с раном/шагом, увеличивает `occurrences` и
объединяет уникальные подтверждения (до 30), а не создаёт дубликат. Перед записью
заголовок, Markdown-описание и evidence проходят ограниченную редукцию известных
форм секретов и ограничение длины; источник хранения —
`apps/server/src/db/database.ts` и `apps/server/src/db/schema.ts`.

Markdown предложения разделяет проблему, вероятную причину, подтверждённые данные,
обходное решение, предлагаемое изменение, ожидаемый эффект и проверку. Отдельно
анализатор заполняет `acceptanceCriteria` (построчно: шаг проходит с первой
попытки; для `fixedByModel` — обходное исправление заменено постоянным; повторный
авторан подтверждает) и `files` — пути репозитория, извлечённые из лога шага
(`extractImprovementFiles` в `packages/shared/src/ci.ts`: только относительные
пути под известными каталогами с расширением, без `node_modules` и `..`).
Повторное наблюдение объединяет файлы с уже сохранёнными. Эти поля нужны очереди
«Улучшения» на доске, где задача создаётся одной кнопкой без редактирования
([projects.md](../projects.md#вычисляемая-колонка-улучшения)). Для проекта,
чьё имя похоже на ChatAI/VoiceChat, рекомендуемое действие — создание задачи sislexa;
для стороннего проекта командный шаг предлагает перенастройку команд, прочий шаг —
тикет техподдержки.

Для действия `create_chatai_task` кнопка в `TaskModal` открывает тот же компонент
как предзаполненный черновик: заголовок, описание и критерии берутся из предложения,
а колонка намеренно не выбрана. Пользователь может выбрать только видимую колонку и
должен явно подтвердить создание. До ответа сервера карточка и вычисляемая проектная
выборка не меняются; во время запроса все статусные действия заблокированы, активная
кнопка показывает загрузку, а ошибка остаётся видимой. После успеха локально
обновляется возвращённое предложение, а серверная публикация `boardChanged`
обновляет доску. Реализация UI и клиентского вызова находится в
`packages/ui/src/components/kanban/TaskModal.tsx`,
`packages/ui/src/remote/ciBridge.ts` и `packages/ui/src/remote/httpApi.ts`.

`POST /api/improvements/:id/create-task` принимает все поля необязательными
(`columnId` по умолчанию — единственная колонка `backlog`, текст — из
предложения; `startPreparation: true` дополнительно запускает подготовку уже
после транзакции и сообщает результат в `preparationStarted`/`preparationError`).
Транзакция проверяет членство, действие и состояние предложения, существование
исходной задачи, принадлежность колонки проекту и непустой заголовок; затем создаёт задачу
с `source='improvement'`, сохраняет ссылку задачи `source_task_id` на исходную
задачу и обратную ссылку предложения `created_task_id`, после чего переводит
предложение в `implemented`. Повтор с тем же предложением не создаёт дубликат, а
возвращает связанную задачу с `created=false`. Контракт результата и поля связей
описаны в `packages/shared/src/ci.ts` и `packages/shared/src/projects.ts`,
хранение — в `apps/server/src/db/database.ts` и
`apps/server/src/db/schema.ts`.

Матрица ручных переходов закрыта: допустимы только `new → accepted`,
`new → rejected` и `accepted → implemented`. Остальные PATCH-переходы сервер
отклоняет с HTTP 409; UI показывает только действия, допустимые для текущего
статуса. Создание задачи разрешено для `new` и `accepted` и само завершает
предложение как `implemented`. Вкладка «Улучшения» по-прежнему загружает записи
при открытии задачи и изменении статуса CI, показывает число `new`, пустое
состояние и аккордеоны; проектная выборка актуальных предложений включает только
`new` и `accepted`. REST-маршруты находятся в
`apps/server/src/routes/ci.ts`.

## Прогресс активного рана и ETA

`AutomationProgress` в `packages/shared/src/ci.ts` — серверный снимок наблюдаемого
CI-процесса: `runId`, монотонная `version`, этап и текущий шаг, состояние,
времена, фактически завершённые шаги, процент либо `null`, ETA-диапазон,
объяснение отсутствующей оценки, ссылка на журнал и разбивка шагов.
`buildCiAutomationProgress` строит его из сохранённых `ci_runs` и верхнеуровневых
`ci_run_steps`; вложенные команды модели не увеличивают общий процент.

Процент определяется только отношением успешно завершённых/пропущенных шагов к
известному числу шагов рана. Пока активен `model_work`, объём заранее неизвестен:
снимок имеет `percent: null` и `totalSteps: null`, а UI рисует indeterminate bar
без `aria-valuenow`. Успех фиксирует 100%; ошибка, таймаут и отмена используют
сохранённый `finishedAt`, поэтому elapsed и ETA после терминала не тикают.
`awaiting_input` преобразуется в явное «Ожидает действия пользователя».

ETA использует среднюю длительность фактически завершённых шагов текущего рана;
пока таких измерений нет — длительности одноимённых шагов успешных ранов проекта.
Результат показывается как приблизительный диапазон ±25%. Для неизвестной работы
модели и при отсутствии измерений вместо числа сохраняется причина.

`Database.ciRunSummary` собирает прогресс на сервере. Board snapshot включает его
в `CiRunSummary`, поэтому данные восстанавливаются после reload. `RunManager`
инвалидирует snapshot после каждого перехода шага; карточка, открытая задача и
связанный чат используют один `AutomationProgressView`. Клиент локально обновляет
только elapsed. При применении realtime summary стор сравнивает `runId` и
`version`: поздний снимок старого запуска или меньшей версии не откатывает новый.
Компонент передаёт числовые ARIA-атрибуты только determinate-шкале, поддерживает
перенос подписей на mobile и отключает движение indeterminate bar при
`prefers-reduced-motion`.

Во вкладке карточки «Ход выполнения» этап «Работа модели» размещается ровно
один раз: `TaskModal` создаёт keyed-контейнер `${runId}:model-work`, а прежний
отдельный верхний `AutomationProgressView` и дублирующая строка системного
статуса удалены. Компактный заголовок единственного контейнера показывает
локализованный статус, determinate или indeterminate-прогресс, процент при его
наличии, текущую стадию и живую либо зафиксированную продолжительность; сырые
значения статуса пользователю не выводятся. По умолчанию контейнер свёрнут, в том
числе при ошибке, а кнопка с `aria-expanded` и уникальным `aria-controls`,
построенным из run id, раскрывается мышью, Enter или Space.

Раскрытая область остаётся в DOM с атрибутом `hidden` и содержит полный
`AutomationProgressView` (времена, ETA, расширенный прогресс, шаги и «Журнал»),
отчёт рана, расход базы знаний и итоговые факты provider/model, результата,
начала, завершения и длительности. Если данных ещё нет, заглушка находится только
внутри этой области. Ссылка «Журнал» не переключает родительский disclosure.

Состояние раскрытия принадлежит `ModelWorkDisclosure` и не вычисляется из
статуса, прогресса или наличия подробностей. Стабильный key сохраняет сам
DOM-контейнер, фокус и пользовательское раскрытие при realtime-обновлениях,
новых данных отчёта и переходе в терминальный статус. Мобильная раскладка
переносит второстепенные поля компактной строки, а длинный текст и `pre` не
создают горизонтальную прокрутку всей карточки. Источник поведения —
`packages/ui/src/components/kanban/TaskModal.tsx`, подробного прогресса —
`AutomationProgressView.tsx`, адаптивной раскладки — `app.css`; единичность
контейнера, доступность, сохранение DOM/focus и отсутствие автораскрытия
закреплены в `TaskModal.dom.test.tsx`.

## Git-транспорт CI-машины MacBook

На этой машине `/opt/homebrew/bin/git` использует кастомный exec-path
`~/.local/git-runtime/libexec/git-core`, в котором отсутствует
`git-credential-osxkeychain`; системный helper при этом находится в
`/Library/Developer/CommandLineTools/usr/libexec/git-core`. Поэтому короткое
`credential.helper=osxkeychain` не находилось именно активным Git, хотя helper был
установлен. Глобальная настройка абсолютного пути к системному helper восстановила
HTTPS credential flow и успешный dry-run push. Это операционная конфигурация этой
машины, а не переносимый дефолт раннера: `apps/agent/src/gitAccess.ts` по-прежнему
проверяет helper через exec-path активного Git и при configure записывает короткое
имя. При похожем сбое надо сопоставить `git --exec-path`, фактический путь helper и
`git config --show-origin --get-all credential.helper`; отдельно диагностика
`insteadOf` показывает, не был ли HTTPS URL переписан на другой транспорт.

## HTTPS Git credential связки проекта и машины

Git-доступ настраивается отдельно для связки `projectId + agentId` во вкладке
«Машины → Git-доступ». Репозиторий берётся из общего HTTPS GitHub URL проекта;
интерфейс принимает fine-grained PAT в password-поле, рекомендует ограничить его
этим репозиторием, минимальными Contents permissions и коротким сроком действия,
а после попытки настройки очищает значение поля. Настройка, замена, проверка
чтения и записи, удаление и диагностика `insteadOf` доступны только при online-
машине; изменяющие credential операции разрешены владельцу проекта. Источники UI
и HTTP-маршрутов — `packages/ui/src/components/ProjectMachineGitAccess.tsx` и
`apps/server/src/routes/projects.ts`.

Сервер проверяет членство пользователя, связь машины с проектом и право владельца,
после чего пересылает запрос онлайн-агенту отдельными сообщениями `git.access` /
`git.access.result`, коррелированными по `requestId`. PAT существует только в
операции `configure`: он не сохраняется сервером и не попадает в
`exec.start.command`. Ожидание ответа и очистка pending-запроса при disconnect
реализованы в `apps/server/src/agents/registry.ts`; контракт безопасного результата
и коды ошибок — в `packages/shared/src/gitAccess.ts` и
`packages/shared/src/agentProtocol.ts`.

Агент принимает только чистый `https://github.com/<owner>/<repo>[.git]` без
userinfo, query, fragment и постороннего хвоста. Git запускается напрямую через
argv и stdin без shell, с отключёнными terminal prompt и интерактивным credential
manager. На macOS и Windows выбирается доступный системный helper. Linux сначала
использует `libsecret`, а на headless-машине без него переходит на отдельный helper
`linux-file`; Termux использует аналогичный `termux-file`. Оба файловых helper
хранят credential только в `~/.voicechat/git-credentials`: каталог принудительно
получает режим 0700, файл — 0600; если права нельзя установить или проверить,
credential удаляется и операция завершается `insecure_credential_file`.
Реализация — `apps/agent/src/gitAccess.ts`.

Проверка сначала выполняет `git ls-remote --exit-code <url> HEAD`, затем
`git push --dry-run <url> <refspec>` и возвращает раздельные `readAccess` и
`writeAccess`, время проверки, аккаунт и безопасный код ошибки. Статус никогда не
содержит PAT или пароль. Диагностика читает `url.*.insteadOf`, применяет самое
длинное совпавшее правило и сообщает исходный и эффективный URL предупреждением;
это объясняет случаи, когда проверяемый HTTPS URL фактически уходит по другому
транспорту.

## Движок и модель: наследование

Конфигурация CI хранится в `ci_llm_configs` отдельно для проекта и задачи.
Эффективная конфигурация `llmEngineId/provider/model` выбирается строго в порядке: переопределение
задачи → настройка проекта → настройки пользователя → системный дефолт. Настройка
задачи снимается `DELETE /api/projects/:id/tasks/:taskId/ci/llm`, после чего она
снова наследует проект. Проектный `GET /api/projects/:id/ci/llm` при отсутствии
собственной строки отдаёт конфигурацию из пользовательских настроек. Выбор и сохранение
на проекте — `CiProjectDefaults`; на задаче — `CiTaskSettings`.

Обычный запуск `CiRunManager.start` получает базовую тройку через
`resolveTaskLlmConfig` и фиксирует в `ci_runs` эффективные `llmEngineId/provider/model`
с приоритетом задача → проект → пользователь → системный fallback. Ранее метод
вычислял этот результат, но без разового выбора ошибочно брал provider/model и
исполнитель из пользовательских настроек; поэтому новый ран мог расходиться с
конфигурацией задачи или проекта. Теперь `taskCi` служит источником всей базовой
тройки, а переданные при запуске `provider/model` перекрывают только пару
создаваемого рана и не меняют сохранённые настройки. После этого по-прежнему
применяются персональные access-проверки и допустимая подстановка пары. Привязанные к проекту разговоры,
включая приватный канбан-ассистент, хранят `NULL` в полях LLM при наследовании и
резолвят проектную конфигурацию заново на каждом ходе. `ci_llm_configs` хранит
также необязательный `llm_engine_id`; его выбирают в `CiProjectDefaults`, а
`TurnManager` применяет в порядке чат → проект → пользователь. Поэтому смена
проекта сразу влияет на наследующие чаты, а их собственные override не
перезаписываются. Перед созданием рана `CiRunManager.start`
(`apps/server/src/ci/runManager.ts`) читает deny-list запускающего пользователя
и фиксирует в `ci_runs` уже разрешённую пару. Если запрошенный provider запрещён,
он заменяется первым разрешённым provider в порядке Claude, Codex; затем
запрошенная для выбранного provider модель сохраняется либо заменяется первой
разрешённой моделью из общего списка. Если доступной пары или модели нет, ран не
создаётся и возвращается понятная ошибка. Это серверная проверка, поэтому её
нельзя обойти сохранённой CI-конфигурацией или разовым выбором при запуске.

Автоматические этапы имеют отдельную конфигурацию `CiStageLlmSelection`. Поля
`llmEngineId/provider/model` наследуются независимо и строго в порядке: этап
задачи → этап проекта → модель проекта → системный fallback. REST-пути
`…/ci/stages/:stage/llm` читают, сохраняют и сбрасывают override проекта или
задачи; менять их может владелец проекта, читать — участник. Допустимый набор
ключей задан `CI_USAGE_KINDS` в `packages/shared/src/ci.ts`: планирование,
разработка, исправление тестов, анализ ручного QA, подготовка данных, code
review, обновление БЗ, релизный анализ и резюме.

«Подготовка к разработке» — исключение из стадийного наследования
(`launchTaskPreparation` в `apps/server/src/server.ts`): новая попытка берёт
только effective-модель проекта, то есть собственную строку `ci_llm_configs`
проекта либо пользовательский fallback проектного API при её отсутствии.
Настройки стадии `planning`, task override и разовый выбор запуска игнорируются.
CLI по-прежнему запускается в профиле нажавшего кнопку.

До создания попытки сервер проверяет точную проектную пару по персональному
deny-list и при запрете возвращает понятную ошибку без подмены и вызова CLI.
Проверенные `llmEngineId/provider/model` атомарно сохраняются в
`task_preparation_runs`; первый ход, correction, продолжение после вопроса и
recovery используют только этот снимок, поэтому смена проекта влияет лишь на
новые попытки. Вкладка подготовки не предлагает отдельный LLM-override и
показывает проектную пару до старта и фактическую сохранённую пару в ленте.
Пустая модель и claude-`default` нормализуются в `sonnet`, у codex — в
`DEFAULT_CODEX_MODEL`. Отдельной записи `ci_stage_runs` и строк расхода у
подготовки нет: её история — `task_preparation_runs`.

Системный fallback у этой цепочки заменяем: четвёртый параметр
`db.resolveTaskStageLlmConfig(projectId, taskId, stage, fallback)` подставляет
свою тройку вместо `claude/opus` (и вместо отсутствующей модели проекта).
Для `kb_update` эффективная тройка вычисляется в `VoiceChatDb.startMergeRun`
до создания merge-рана. Последний development-ран задачи служит fallback; если
его нет, используется `ciLlmDefaultsForUser` запустившего merge. Поэтому
приоритет равен: разовый выбор merge-рана → этап задачи → этап проекта → модель
проекта → снимок development-рана → пользовательские и системные значения.
После персонального deny-list фактические `llmEngineId/provider/model` вместе с
исходно запрошенной парой сохраняются в `merge_runs`.

`kbUpdateForMerge` (`apps/server/src/ci/modelHooks.ts`) настройки повторно не
резолвит, а использует неизменяемый LLM-снимок merge-рана. Контекст и CLI-профиль
он по-прежнему строит из последнего development-рана задачи
(`/data/cli-users/<base64url(userId)>`, `run.triggeredBy` development-рана).
Так исторические метаданные совпадают с фактическим запуском, а смена настроек
после постановки merge в очередь не меняет исполнитель. Без резолва в
`startMergeRun` стадийный Codex-override терялся, merge фиксировал глобальный
`claude/opus` и мог завершаться сообщением «Модель не ответила — база знаний не
обновлена» уже после успешного прогона тестов.

На старте модельного этапа `RunManager` один раз резолвит конфигурацию и передаёт
хуку неизменяемый снимок; `modelHooks.ts` больше не перечитывает глобальный
`stageModels` посреди работы. Для разработки, fix-loop, обновления БЗ и резюме
создаётся отдельная запись `ci_stage_runs` со статусом, снимком LLM, временем и
итогом; `CiRunDetail.stageRuns` возвращает эти записи рядом с обычными шагами.
Расход этапа вычисляется из `ci_run_usage` по его виду и временному окну, поэтому
историческая лента не меняется после перенастройки. Fix-loop получает эффективную
конфигурацию этапа `fix`, а безопасный fallback вспомогательного хода берётся из
эффективной модели разработки задачи.

`ci_runs.llm_engine_id/llm_provider/llm_model` — базовый неизменяемый снимок
рана. Он не переписывается стадийными override и показывается с подписью
«Базовая модель рана». `VoiceChatDb.ciExecutionLlm`
(`apps/server/src/db/database.ts`) формирует `CiRunDetail.executionLlm` и
`CiRunSummary.executionLlm` исключительно из сохранённого базового снимка
`ci_runs` и сохранённых снимков `ci_stage_runs`: сначала выбирается активная
стадия, после её завершения — последняя историческая, а до первой стадии
источником служит ран (`source: run`). Поле `base` всегда остаётся парой из
`ci_runs`, поэтому лента, карточка и модальное окно показывают одну базовую пару и
не подмешивают текущие настройки. В частности, `Claude · default` допустимо лишь
при буквально сохранённом `llm_model='default'`, а не как UI-фолбэк. Контракт
снимка находится в `packages/shared/src/ci.ts`.

При старте и завершении каждой стадии `emitStage` в
`apps/server/src/ci/runManager.ts` заново читает деталь рана, рассылает
`ci.snapshot` подписчикам ленты и вызывает обновление доски. Поэтому
`RunFeed.tsx` получает фактическую модель из детали рана, а `TaskCard.tsx` и
`TaskModal.tsx` — из `CiRunSummary`; переход между `model_work`, `fix`,
`kb_update`, `summary` и другими стадиями виден без перезагрузки. Reconnect и
REST-загрузка восстанавливают те же сохранённые значения. UI подписывает текущий
этап и фактическую пару provider/model, а отличающуюся базовую пару показывает
отдельно. Пустая модель отображается как «Модель не указана» и не заменяется
первым значением селектора. Регрессия защищена тестами `runManager.test.ts` на
проектную и задачную Claude-модель, literal `default`, `executionLlm.base` и
приоритет разового выбора, а `RunFeed.dom.test.tsx` закрепляет отображение
`Claude · default` из сохранённого базового снимка.

## Выполнение

`createCiRunManager` (`ci/runManager.ts`) — процесс-глобальный менеджер по образцу
`TurnManager`: прогон слот-за-слотом, общая FIFO-очередь сервера по лимиту
`maxConcurrentRuns` (раны разных задач идут **параллельно**, см. ниже), отмена и
откат Task в `prev_column_id` при ошибке. Development заканчивается единственной
обязательной публикацией task-ветки: после команд `after_model` системный
`pushTaskBranch` фиксирует branch/SHA/машину и `pushed=1` в `ci_workspaces`.
Неуспешный push делает ран failed; успешный переводит карточку к подготовке
ручного QA.

### Диагностика транспорта Git на CI-машине

Ошибка HTTPS push относится к учётным данным самой связанной машины, а не к
проектной роли sislexa. Проверять её надо в рабочей копии тем же remote и через
`git push --dry-run` с полностью указанным refspec; имя аккаунта можно получить
из настроенного credential helper, не печатая пароль или token. На текущей машине
MacBook `origin` использует `https://github.com/sislex/voiceAIChat.git`, macOS
Keychain отдаёт аккаунт `sislex`, и dry-run в этот репозиторий проходит. SSH сейчас
не является фолбэком: `ssh -T git@github.com` и dry-run на
`ssh://git@github.com/sislex/voiceAIChat.git` отвечают `Permission denied
(publickey)`. Глобальное правило `insteadOf` переписывает форму
`git@github.com:…` в HTTPS, но не явный `ssh://…`; менять origin на явный SSH
имеет смысл только после отдельной успешной проверки ключа и права записи.

Affected-check, встроенный `kb_update`, legacy merge, production deploy и cleanup
удаляются из `after_model` идемпотентной миграцией. Записи справочника и
пользовательские команды сохраняются. Старый снимок слота дополнительно
фильтруется раннером без создания даже skipped-шагов. Workspace остаётся активным
на подготовке QA, ручном QA и ожидании merge; его удаляет общий механизм только
после успешного merge или ручного переноса задачи в Done. Модель может запускать
доступные локальные проверки как инструменты, но они не заменяют обязательный
merge-gate.

Рабочая копия, оставшаяся от **упавшего или отменённого** рана этой же задачи,
чинится сама: системный шаг «Подготовка рабочей директории» нового полного рана
видит `<workspace>/<slug>/.git` и приводит копию в чистое состояние
(`git stash push --include-untracked` → `reset --hard` → `clean -fd`; stash
оставляет работу восстановимой). Без этого следующий запуск падал на шаге
клонирования с exit `66`, и «починили → запустили снова» требовало ручного
«Откатить изменения и повторить», а карточка снова светилась красным. Стратегия
`clean` сносит папку целиком (чинить нечего), стратегия `fail` по-прежнему
защищает от **чужого** содержимого — но своя копия задачи под её запрет не
попадает, иначе повтор после падения был бы невозможен в принципе. Exit code `66`
остаётся страховкой на остальные случаи: ран останавливается, UI требует явного
подтверждения, затем `discardChangesAndRetry` выполняет `git reset --hard` +
`git clean -fdx`, пишет аудит и запускает новый полный ран. Команды выполняются на машине по умолчанию
проекта через `AgentCommandExecutor` (`ci/executor.ts`) поверх нового
`AgentRegistry.execStream` — потоковый форвард `exec.chunk` (агент не пересобирается);
cwd/env собираются с shell-escape (пользовательский ввод — только через env, не
конкатенацией). Секреты маскируются в логе.

## Пустой ход модели не может закончиться успехом

После успешного модельного хода раннер вставляет системный шаг «Проверка
результата модели» (`ensureModelProducedWork`): в клоне ищутся коммиты сверх
`$BASE_BRANCH` и незакоммиченные изменения, пусто — скрипт выходит с кодом `70`.
Саму пустоту за ошибку не считают: «модель не запускалась» отличают от «модель
работала впустую» по счётчику вызовов инструментов рана (`ci_run_tool_calls`).
Есть вызовы и нет изменений — ран останавливается: слот «после» **целиком**
пропускается (значит, и пуш ветки, и cleanup, и мерж, и пересборка прода),
карточка остаётся в рабочей колонке, рабочая копия сохраняется, а в резюме — и в
ленте, и в связанном чате — отдельной строкой сказано «Работа не сдана». Ран
закрывается как `failed`.

Проверка появилась после рана `d2ba80bc` (CHAT-108): модель 604 с читала код, не
смогла записать ни одного файла, прямо написала в ответе «изменений и коммита не
создано» — и ран закрылся успехом, карточка уехала в «Готово», клон удалили.
Так вышло потому, что каждый следующий шаг по отдельности отрабатывает вхолостую
с нулевым кодом: коммит при пустом индексе печатает «Нет незакоммиченных
изменений — коммит не нужен» и выходит с `0`, мерж — `Already up to date`,
пересборка — «прод-репозиторий на том же коммите». Первопричину того рана
(файловые инструменты моста отвергали абсолютные пути) чинит `remotePath`,
см. [llm.md](../llm.md#проброс-bash-на-машину-пользователя).

Сама проверка не отработала (git сломан, машина отвалилась) — ран не рубится: в
ленте остаётся строка «Проверку результата модели выполнить не удалось», а исход
решают следующие шаги.

## Параллельные раны

Раны **разных задач** одного проекта выполняются одновременно в пределах
`maxConcurrentRuns`. Когда лимит исчерпан, ожидающий ран выбирается не по FIFO,
а по **актуальному** порядку карточек его проекта в колонке `development`: выше
стоят `urgent`, затем `high`, `medium` и `low`; одинаковый приоритет сохраняет
ручной порядок (`position`, с устойчивым fallback по времени создания и id).
Поэтому смена приоритета или ручная перестановка карточки, пока её ран ждёт,
влияет на следующий освобождённый слот. У разных проектов общей колонки нет, так
что их относительный порядок остаётся порядком постановки. Порядок доски задаёт
`compareTasksInColumn` в `packages/shared/src/projects.ts`, выбор ожидающего —
`createCiRunManager` в `apps/server/src/ci/runManager.ts`. Работает это
только потому, что раны изолированы по построению: рабочая директория —
`{repos_root}/{project}/{issue_key}`, ветка — по шаблону
`{task_number}`, где `{task_number}` — полный ключ вида `CHAT-172`; npm-кэш —
`{repos_root}/.npm-cache/{project}-{task_seq}`. Заголовок задачи не участвует в
идентичности новой ветки или workspace. Два прежних стандартных шаблона
`feature/{task_number}` и `feature/{task_number}-{slug}` при старте мигрируются
на новый; явно сохранённые нестандартные шаблоны с `{slug}` продолжают работать.
Инвариант закреплён проверкой на старте `execute`: если папку или ветку уже занял
другой активный ран (сломанный шаблон ветки, совпавший номер задачи), ран не
начинает работу — в ленте появляется шаг «Проверка изоляции рабочей директории»
со статусом `failed`, в аудите — `run.isolation_conflict`.

**Один активный ран на задачу.** `start`, `retryFromFailed` и
`discardChangesAndRetry` не создают второй незавершённый ран: для
`running` и `awaiting_input` REST отвечает 409, потому что два рана одной
задачи делили бы папку и ветку. Единственное исключение — параллельный запуск
уже существующего `queued`-рана: он продвигает ту же запись, а не создаёт новую.

**Параллельный запуск мимо очереди.** Помимо обычного запуска в общую
FIFO-очередь есть `launch: 'parallel'` (`CiRunStartOptions`, кнопка
«Параллельно» на карточке и в модалке задачи). Если активного рана нет, создаётся
новый ран и сразу уходит в работу, не занимая серверный слот и не считаясь в
`maxConcurrentRuns`. Если ран этой задачи уже имеет статус `queued`,
`start` сначала выбирает доступную online-машину, затем `promoteQueuedRun`
сохраняет её в том же ране, удаляет его waiter из общей очереди и пробуждает с
признаком bypass. Идентификатор рана сохраняется; событие
`run.promoted_parallel` фиксирует `agentId` и `bypassQueue: true`. Проверка
статуса, извлечение waiter и пробуждение синхронны в одном ходе event loop:
конкурирующий parallel-запрос видит уже продвинутый ран и получает 409. Если
online-машины нет, продвижение не начинается и ран остаётся в FIFO.

Способ запуска не персистится — повтор упавшего рана идёт через очередь. Машину
parallel-запуск выбирает сам (`pickCiRunAgent` в
`packages/shared/src/ci.ts`): машина проекта по умолчанию, если на ней нет
активных ранов; иначе машина проекта без активных ранов; иначе машина с
минимальным их числом (при равенстве — машина по умолчанию, затем порядок
списка). Загрузку считает `countActiveCiRunsByAgent()`: незавершённые раны
(`queued/running/awaiting_input`) по всем проектам, причём ран с пустым
`agent_id` учитывается за машиной по умолчанию его проекта — иначе она
выглядела бы свободной. Карточка с явно закреплённой машиной
(`Task.agentId`) и при параллельном запуске идёт на неё, автоподбор — только
для «наследующих» карточек.

**Явный запуск на указанной машине.** В настройках CI задачи после выбора
конкретной online-машины основная кнопка «Запустить на этой машине через
очередь» вызывает обычный `POST …/ci/run` с `agentId`. Такой ран фиксирует
`agentSelectionSource: explicit`, занимает обычный серверный слот и уважает
`maxConcurrentRuns`; выбранная машина не означает обход очереди.

Обход лимита отделён в опасное действие «Запустить мимо очереди…» и требует
подтверждения с предупреждением о нагрузке. Только после подтверждения уходит
`POST …/ci/run-on-machine` (`REST.ciRunForceStart`) →
`CiRunManager.forceStartOnMachine`. Простаивающая задача стартует сразу, мимо
очереди, на указанной машине. Ран задачи, ещё стоящий в очереди, **не
отменяется, а продвигается** (`promoteQueuedRun`): тот же ран получает машину,
выдёргивается из очереди ожидания и уходит в работу, не трогая счётчик слотов.
В БД способ отмечается `agentSelectionSource: explicit_bypass`, в аудите —
`run.forced_to_machine` с `bypassQueue: true`, а в шапке ленты показывается
метка «мимо очереди». Проверка «ран ещё queued» и продвижение выполняются
синхронно в одном ходе event loop, поэтому уже выполняющийся ран не
перезапускается. Машина должна быть доступна запускающему лично либо через
проект задачи, иначе сервер отвечает 409.

**Машина рана.** `execute` берёт только зафиксированный `runRow.agentId` и повторно проверяет доступ инициатора и online-статус. Изменение default или предоставления не переписывает историю и не вызывает автоматического переключения; legacy NULL не подменяется текущим `project.defaultAgentId`.

**Общие ресурсы вынесены из разработки.** Настроенные в слоте
`after_model` команды merge в базовую ветку и production rebuild/deploy не
доходят до `runCommandStep`: раннер создаёт для них шаг `skipped` и пишет в
лог, что операция отложена до самостоятельной стадии workflow. Поэтому ран
разработки не захватывает mutex merge/deploy и не дренирует очередь перед
пересборкой production; эти механизмы относятся к legacy-пути выполнения таких
команд внутри разработки.

## Отдельный merge-ран

Development CI только готовит и отправляет ветку задачи; безопасное слияние в
`main`, проверки до push, восстановление после рестарта и отдельная realtime-
лента принадлежат самостоятельному `MergeRunManager`. Полное фактическое
описание контракта, стадий, защиты main и UI — в
[merge-runner.md](merge-runner.md).

## Вкладки карточки задачи

`TaskModal` держит выбранную вкладку локально. Большинство панелей остаются
смонтированными при переключении и сохраняют введённые черновики, но сетевые
`TaskPreparationTab` и `MergePanel` условно монтируются только на своих активных
вкладках. При скрытии они размонтируются, снимают realtime-подписки и debounce-
таймеры; повторное открытие создаёт новый одиночный первоначальный REST-снимок.
Вкладки следуют порядку
workflow: «Общее» → условная «Подготовка к разработке» → «Настройки» → «Ход
выполнения» → условные «Component QA», «Интеграционные тесты», «Automated QA» →
«Ручное QA» → «Merge» → «Лента рана».
«Подготовка к разработке» видима только у обычной задачи в `backlog`,
`preparation` или `ready`, когда существует `taskPreparationRunId` либо активный
preparation-run. QA-вкладка видима на своей или более поздней workflow-стадии
либо при сохранённой истории ранов этого этапа. Первоначальный выбор вкладки
идёт по приоритетам: активный preparation-run (`taskPreparationStatus ===
'running'`) открывает «Подготовку к разработке» при любом способе открытия
карточки, следом её же открывает deep-link `initialTab === 'preparation'` (но
только если вкладка видима), затем колонка QA-стадии выбирает свою вкладку,
затем активный development-/merge-ран выбирает «Ленту рана», а без активного
процесса открывается «Общее». `defaultTab()` пересчитывается только при
монтировании и смене `task.id`, поэтому обновление той же карточки не сбрасывает
вкладку, выбранную пользователем вручную. Эффект загрузки QA-истории зависит только от `task.id`,
поэтому обновление того же task не сбрасывает ручной выбор. На узком экране
строка вкладок прокручивается горизонтально.

Эти три вкладки обслуживает отдельная сущность ранов `qa_stage_runs` со своей
таблицей, REST-набором `…/qa/runs/:stage` и панелью `QaStageRunPanel`: она не
пересекается с `ci_runs`, `component_qa_runs`, ручным QA и merge-раном.
Открытие вкладки делает только GET и ран не запускает; исполнителя у этих ранов
пока нет. Модель данных, идемпотентный старт, гейты перехода по колонкам,
восстановление после рестарта и границы реализации — в
[qa-stage-runs.md](qa-stage-runs.md). Вкладка «Component QA» при этом
по-прежнему показывает старую `ComponentQaPanel` поверх `component_qa_runs`
([manual-qa.md](manual-qa.md)).

В шапке карточки отдельной строкой показаны ключ задачи и полный заголовок,
текущая колонка, активная фаза development/merge и визуально отдельный результат
последнего завершённого запуска. Связанный чат открывается компактным действием
шапки и отдельной вкладки не имеет. Заголовок — многострочное поле с переносом,
а описание и критерии находятся в одном вертикальном scroll-контейнере и в
просмотре используют один компонент Markdown.

«Настройки» вертикально монтируют машину, движок/модель и команды без внутренних
табов. Блок «Тестовое окружение» (`FeaturePreviewSection`) находится первым во
вкладке «Ручное QA», перед `ManualQaPanel` с тест-кейсами и QA-сессией.
`CiTaskSettings` сохраняет прежние серверно проверяемые режимы
`commands`, `machine` и `model`: сохранение настройки само ран не запускает.
Каталог машины объединяет личные и проектные машины с дедупликацией по `agentId`,
показывает online/offline, наследование default и утраченный выбор; `Task.agentId
= null` означает наследование машины проекта. При открытии карточки и смене
`projectId:taskId` машинные данные очищаются и запрашиваются заново: до успешного
ответа селектор заменён блокирующим skeleton и не показывает прежний project
default. Ошибка запроса отображается через `ErrorState` с технической деталью и
кнопкой повтора, успешный пустой каталог — через `EmptyState`; только ответ для
текущего ключа открывает селектор и применяет наследуемую либо явно выбранную
машину. «Ход выполнения» имеет подтабы
«Обзор», «Работа модели», «Проверки», «Изменения», «База знаний», «Результат и
доставка», «Ресурсы» и использует серверные progress/report/KB данные.

«Подготовка к разработке» использует только историю `task_preparation_runs` и не
смешивает её с development/merge ни визуально, ни по данным: её панель
(`packages/ui/src/components/kanban/TaskPreparationTab.tsx`) не знает про
`ci_runs`, `merge_runs` и `getTaskReport`, а «Лента рана» — про подготовку.
Прежний inline-блок `task-modal-preparation` на вкладке «Общее» удалён целиком,
поэтому «Начать подготовку задачи» осталось только на карточке в TODO; из
модалки первый запуск не делается, а из вкладки доступен лишь повтор.

Навигация — hash-deep-link `#/projects/:projectId/task/:taskId/preparation`.
Кнопка «Лента подготовки» на карточке вызывает `onOpen(task.id, 'preparation')`,
`KanbanBoard` передаёт таб вверх через `onOpenTaskChange(taskId, tab)`,
`ProjectBoard` хранит его в состоянии и дублирует в адрес через
`onOpenTaskRouteChange`, а `App.tsx` разбирает `segments[4] === 'preparation'`
(соседний сегмент того же уровня, что и `/chat/:chatId`) и возвращает его в
`initialOpenTaskTab` → `TaskModal.initialTab`. Побочный эффект той же проводки:
теперь любое открытие карточки с доски пишет `#/projects/:id/task/:taskId`, а
закрытие возвращает `#/projects/:id`. Дальнейшее ручное переключение вкладок
внутри модалки адрес не меняет.

`TaskPreparationTab` грузит все попытки задачи одним `loadRuns` (свежие первыми),
отдельно получает effective LLM-настройку через `getTaskPreparationLlm` и каталог
`CiTaskMachines`. До первого запуска селектор «Машина подготовки» хранит в value
`agentId`, а подпись option строит из непустого trim-имени с fallback на `agentId`;
записи с пустым `agentId` не отображаются. Вкладка выбирает effective project
machine либо первую доступную online-машину и показывает явное сообщение о
fallback. Выбранные `machineId`, `llmEngineId`, `provider` и `model` передаются в
launch-selection и фиксируются в новой попытке. После загрузки история выбирает активную
(`task.taskPreparationRunId`) либо первую в списке и даёт
открыть ленту любой прошлой попытки кнопками списка «Предыдущие попытки»
(`data-testid="task-preparation-history"`, подпись «Попытка N · дата · статус»).
Показывает `Статус: выполняется|успешно|ошибка|отменён`, «Причина ошибки» в
`role="alert"` для failed, список `gateReasons`
(`task-preparation-gate-reasons`), потоковый `log` в `aria-live="polite"` и
пустое состояние `task-preparation-empty` («Подготовка к разработке ещё не
запускалась»), когда истории нет. История загружается один раз при открытии или
смене задачи. Дальнейшая синхронизация идёт по адресному WS-событию
`preparation.run.updated` (`projectId`, `taskId`, `runId`), одному сигналу после
reconnect либо после пользовательской мутации. Совпадающие события склеиваются
100-миллисекундным debounce; чужие project/task игнорируются. Если событие приходит
во время GET, допускается одна последующая синхронизация. Cleanup при смене задачи
или размонтировании снимает callbacks, очищает debounce и не даёт устаревшему ответу
изменить состояние. Постоянного polling нет ни для активных, ни для пассивных или
терминальных статусов.

Действия ограничены статусом самого рана, а не UI: «Отменить» рисуется только
при `status === 'running' && canCancel`, «Повторить подготовку» — только при
терминальном статусе с `canRetry`, а `canRetry` в
`mapTaskPreparationRun` истинен лишь для `failed` и `cancelled`. То есть
успешную подготовку повторить из вкладки нельзя (опциональный пункт требования
не реализован); повторный проход по успешной задаче — это обычный перенос
карточки обратно в `preparation`. Development-действия «В очередь» и
«Параллельно» на стадиях `backlog`/`preparation` не рисуются ни на карточке, ни
в модалке.

Контракт: `GET /api/projects/:id/tasks/:taskId/preparation/runs` (история),
`DELETE /api/task-preparation/runs/:runId` (отмена),
`POST /api/task-preparation/runs/:runId/retry` (повтор; 404 на чужой/неизвестный
ран, 409 если `canRetry` ложен). Retry не переиспользует запись, а зовёт тот же
`launchTaskPreparation`, то есть `startTaskPreparationRun` вставляет НОВУЮ строку
с `attempt = MAX(attempt)+1` по задаче — предыдущие попытки остаются нетронутыми.
Не путать два счётчика: `attempt` — порядковый номер пользовательской попытки
подготовки, а `maxAttempts: 2` в маппинге — константа внутренних повторов вызова
модели внутри одной записи (`sendAttempt` с коррекцией промпта). Рендерер ходит
через мост, каналы `tasks:listPreparationRuns`, `tasks:cancelPreparationRun`,
`tasks:retryPreparationRun` (`packages/shared/src/ipc.ts`,
`packages/ui/src/remote/httpApi.ts`). WS-инвалидация и reconnect доставляются через
`RendererBoardBridge.onPreparationRunUpdated`/`onReconnect`; desktop без
`window.board` остаётся вне этой realtime-проводки.

Отмена жива и на сервере, а не только в БД. `server.ts` держит
`taskPreparationHandles: Map<runId, {cancel()}>` с handle CLI-вызова: DELETE
переводит запись в `cancelled` и глушит процесс, а `onDone`/`onError` перед
работой перечитывают ран и выходят, если он уже не `running`, — иначе поздний
`onError` запускал бы внутренний повтор у отменённой подготовки. Хук
`app.onClose` отменяет все живые handle, чтобы CLI-дети не пережили закрытие
приложения и не постучались в закрытую БД.

With an active [local stand binding](../machines.md#local-stands-in-chat),
an ordinary workspace turn skips the project checkout refresh. Task workspaces
keep their existing machine and checkout selection.

Before task preparation or a regular project chat turn, `ensureProjectMainCurrent`
refreshes the shared checkout on the selected machine. The script in
`apps/server/src/server.ts` clones an empty or missing directory from `gitUrl`,
stashes local changes including untracked files, and then fetches. A successful
fetch less than two minutes old can be reused when the remote ref still exists.
After fetch it returns a checkout left on another branch to the base branch and
runs `merge --ff-only --no-stat`. Fetch errors, unsafe cleanup, failed checkout,
divergent history or a SHA mismatch stop preparation.

The quiet no-tags fetch and stat-free fast-forward keep a large update from
crowding the optional `AUTOHEAL` notice and required `BASE_SHA` out of the
agent's 200 KiB command-result buffer. Both markers are emitted only after HEAD
matches `refs/remotes/origin/<base>`; `apps/server/src/projectSync.ts` rejects a
successful command without the full SHA. See
[shared checkout](../machines.md#managed-git-workspace-разговора). Merge runs
use a separate clone.

К самому отказу сервер прикладывает **готовое исправление**: `claude.error`
несёт поле `fix { label, prompt, skipProjectSync }`, клиент рисует кнопку прямо
в баннере ошибки чата, а нажатие отправляет `prompt` обычной репликой в этот же
чат — правит модель, на этой же машине, в этой же копии. Ход-исправление
помечен `skipProjectSync`, поэтому системный preflight для него пропускается
(иначе кнопка упиралась бы в тот же отказ по кругу), но модель получает явное
предупреждение, что копия не сверена с origin и чинит её именно она. Промпт
пошаговый и намеренно осторожный: показать `status --porcelain` и `stash list`,
нужное сохранить, лишнее убрать только по названным путям, вернуть базовую
ветку и подтвердить чистое дерево; чужую незавершённую работу — не удалять, а
показать. Путь флага: `claude.send` → `StartTurnRequest.skipProjectSync` →
пропуск `ensureProjectMainCurrent`; в UI — `shellStore.errorFix`,
`ChatColumn.onFixError` и `chatStore.submitFix` (одноразовый флаг живёт в
замыкании стора, а не в снимке состояния). Shell-скрипт
использует `worktree_status`, а не специальную read-only переменную `status` zsh.
В fetch-refspec границы имени переменной записаны как
`refs/heads/${base}:refs/remotes/origin/${base}`: форма `$base:refs` в zsh
разбирается как parameter modifier `$base:r` и повреждает имя remote ref.

«Лента рана» сразу монтирует `TaskRunFeed` внутри карточки: промежуточной кнопки и
отдельного окна нет. При первом открытии он параллельно читает development-историю
из `getTaskReport` и merge-историю из `listMergeRuns`, показывает
«Загрузка технической ленты…», затем выбирает активный development/merge-ран,
иначе самый свежий завершённый. Селектор группирует типы в отдельные
`optgroup` и рядом показывает чип `Development`/`Merge`; отсутствие запусков и
ошибка списка имеют отдельные состояния, ошибка допускает повтор без закрытия
карточки. Панель создаётся только у открытой вкладки, поэтому история выбранного
development-рана запрашивается сразу при входе в неё.

Development-вариант использует штатный `RunFeed` непосредственно в панели:
шаги, модельные команды, stdout/stderr, вопросы и действия остаются теми же, что
в полной технической ленте. Компонент подписывается только на выбранный `runId`,
отбрасывает кадры других запусков и при переключении отписывается от прежнего.
REST-история, snapshot и live-кадры объединяются без очистки уже показанного:
шаги — по `step.id`, лог — по монотонному `CiLogLine.seq`, интеракции и fix-попытки
— по `id`. То же объединение истории и realtime применяется в `projectsStore`, так
что повторный кадр и reload/reconnect не создают дубль и поздний REST-ответ не
стирает свежую запись.

`RunFeed` сам является вертикальным scroll-контейнером. Пока пользователь у
нижней границы, новые события прокручивают его к концу; ручная прокрутка вверх
выключает автопрокрутку и показывает липкую кнопку «К новым событиям». Нажатие
возвращает к концу и снова включает следование. Merge-лог соблюдает то же правило
и при ошибке своей первоначальной загрузки показывает «Повторить».

Панель «Лента рана» — единственная вкладка `TaskModal` с классом
`.task-run-feed-tab`: её flex-basis и ширина равны `100%`, а `min-width: 0`,
`max-width: 100%`, `box-sizing: border-box` и скрытое внешнее переполнение не дают
содержимому расширить модалку. `TaskRunFeed` оборачивает тем же полноширинным
`.task-run-feed` не только development- и merge-ленты с селектором попыток, но и
загрузку, ошибку и пустое состояние. Вложенные шаги, статусы, детали и служебные
блоки ограничены `min-width: 0`/`max-width: 100%`; длинные маршруты и сообщения
переносятся, а строки терминалов прокручиваются по горизонтали только внутри
`.ci-log` и `.merge-terminal`. Инвариант одинаков для desktop/mobile и тем, при
этом CSS остальных вкладок не меняется. Источники —
`packages/ui/src/components/kanban/TaskModal.tsx`,
`packages/ui/src/components/ci/TaskRunFeed.tsx` и `packages/ui/src/styles/app.css`.

## Ручное исключение ожидающего рана

На карточке с `queued`-раном есть опасная кнопка «Убрать из очереди» с подтверждением; после подтверждения она вызывает `POST /api/ci/runs/:runId/dequeue` (`REST.ciRunDequeue`). `CiRunManager.dequeue` без `await` в одном ходе event loop проверяет статус, отменяет ещё активный ожидающий ран и переносит его задачу в колонку с semantic type `backlog` (TODO); ран финализируется как `cancelled`, а аудит получает `run.dequeued`. Повтор для уже отменённого рана идемпотентно возвращает `removed`; отсутствие активного локального исполнителя, например после рестарта, даёт `not_queued` и не меняет доску.

Этот запрос не является общей отменой рана: его типизированный результат (`CiQueueRemovalResult` в `packages/shared/src/ci.ts`) различает `removed`, `running`, `not_queued` и `not_found`. Если к обработке запроса `execute` уже успел перевести ран в `running` или `awaiting_input`, сервер не отменяет его и возвращает `running`; store сразу применяет полученный актуальный ран и показывает подсказку открыть ленту и остановить выполнение, если задачу всё ещё надо вернуть в TODO. Поэтому интерфейс не сообщает ложный успех в гонке старта. Кнопка видна только пока сводка рана `queued` (`packages/ui/src/components/kanban/TaskCard.tsx`).

## Перенос из разработки в TODO

`POST /api/projects/:id/tasks/:taskId/move` (`apps/server/src/routes/projects.ts`) отдельно обрабатывает перенос карточки из колонки `development` в `backlog` (TODO). Он берёт последнюю сводку CI-рана задачи до переноса. Для `queued` синхронно вызывает `CiRunManager.dequeue`: ран финализируется как `cancelled`, поэтому успешный перенос не оставляет его в очереди для последующего запуска. Вызов не содержит `await`, так что исполнитель не может начать этот ран между проверкой и исключением.

Если последний ран уже `running` или `awaiting_input`, `dequeue` не маскирует выполнение: маршрут отвечает `409` с требованием сначала остановить ран в его ленте, а карточка остаётся в исходной колонке. Карточка без активного рана переносится обычным образом. Это правило действует только для направления `development` → `backlog`; остальные перемещения не меняют очередь.

## Автозапуск при переносе Ready for Development → Development

Перенос карточки из системной `ready` в системную `development` — единственный
drag&drop-переход, который сам ставит обычный development-run в общую
FIFO-очередь. Триггер сужен намеренно: маршрут `tasks/:taskId/move` требует
одновременно `semanticType` цели `development`, семантику `ready` у колонки
источника и чтобы сервер видел карточку либо ещё в `ready`, либо уже в
`development`. Колонку источника присылает клиент полем `fromColumnId`
(`tasks:move` в `packages/shared/src/ipc.ts`, снимок `columnId` до
оптимистичного переноса в `moveTask`, `packages/ui/src/store/domains/projectsStore.ts`) —
без него повторный или конкурирующий запрос уже не смог бы отличить настоящий
переход от сортировки, потому что карточка к тому моменту лежит в
`development`. Переход из `backlog`, `component_qa`, `done` и любой другой
стадии, как и перетаскивание внутри `development`, остаётся обычным `move` без
побочных эффектов.

Порядок операций обратный привычному: сначала ран, потом колонка.
`CiRunManager.startForDevelopmentTransition` идемпотентно возвращает
`{ run, existing }`: сперва ищет активный ран задачи запросом
`VoiceChatDb.activeCiRunForTask` (`queued`/`running`/`awaiting_input`), при
находке переиспользует его, иначе выполняет обычный `start()` со стандартными
настройками задачи и проекта — без параметров, доступных явному запуску.
Проверка-и-создание идёт синхронно, в одном ходе event loop, поэтому два почти
одновременных переноса одной карточки дают ровно один ран; на всякий случай
после отказа и после исключения из `start()` проверка активного рана
повторяется, и найденный ран возвращается как существующий. Запрос, у которого
`fromColumnId` указывает на `ready`, а карточка уже фактически в `development`
(проигравший гонку второй запрос), вызывает менеджер с `createIfMissing = false`
— он только переиспользует активный ран и отвечает 409, если такого нет.
Только после успеха маршрут двигает карточку `db.moveTask` с запрошенными
`afterId`/`beforeId`, шлёт `boardHub.emit` и возвращает задачу; id связанного
рана уходит заголовком `x-ci-run-id` для диагностики и тестов — UI его не
читает, ран приезжает на доску следующим снимком.

Ошибка постановки в очередь оставляет карточку в `ready`: маршрут отвечает 409 с
человекочитаемым `error` от `start()` (машина проекта не задана, выбранная
машина offline или больше недоступна, нет доступных движков и моделей, для
задачи уже выполняется ран), а отсутствие CI-менеджера — 503 «Сервис запуска
development-run временно недоступен». Оптимистичный UI по отказу восстанавливает
предыдущий снимок доски и показывает текст ошибки тостом с «Повторить»
(`moveTask` → `fail`). Диагностика — структурные записи `pino`:
`development transition linked to run` с `runId` и флагом `existing` на успехе и
`development transition rejected` с причиной на отказе.

Автозапуск не подменяет и не блокирует явное действие «Параллельно»: оно
остаётся отдельным пользовательским запуском (`launch: 'parallel'`, мимо FIFO и
лимита общей очереди, с автоподбором машины), а drag&drop всегда создаёт
обычный queued-run. Общий инвариант «один активный ран на задачу» никуда не
делся, но у двух проверок разная память: `start()` смотрит in-memory карту
активных исполнителей, а переход — таблицу `ci_runs`, поэтому после рестарта
сервера перенос переиспользует уцелевший `queued`-ран, а не создаёт второй.
Сценарии закрыты тестами `apps/server/src/ci/runManager.test.ts` (гонка двух
переносов, отказ без машины, отсутствие рана при прочих переходах и при
сортировке) и `packages/ui/src/App.projects.dom.test.tsx` (тост с причиной и
откат карточки в `ready`).

## Куда уезжает карточка после рана разработки

`settleTaskColumn` завершает ран одним переносом. Успешная разработка без
legacy merge-шага всегда переходит в колонку с semantic type `component_qa`;
интеграционные и ручные проверки больше не подменяются development-run.
Development-run нельзя запустить из `backlog` или `preparation`. Это правило
подтверждает текущая реализация `settleTaskColumn` в
`apps/server/src/ci/runManager.ts`: целевой semantic type выбирается как
`component_qa`, а `done` — только при найденном успешном legacy merge-шаге.
Наличие успешного legacy merge-шага по-прежнему переводит старый workflow в
`done`.
Если целевой semantic type отсутствует в проекте, `settleTaskColumn` не двигает
карточку; успешный перенос фиксируется событием `run.component_qa` или
`run.task_done` (`apps/server/src/ci/runManager.ts`).
Ошибка, отмена или таймаут могут вернуть карточку в `prev_column_id`
через `rollbackTask`, только пока она остаётся в `run_column_id` этого рана и
нет более нового активного рана. Ручной перенос после запуска имеет приоритет;
если нужной колонки нет, карточка также остаётся на месте.

Повтор полного рана и `retryFromFailed` на время исполнения возвращают карточку
в `development`, а после успеха снова отправляют её в `component_qa`.
Неудачный push ветки по-прежнему закрывает ран как `failed`, поэтому до
успешного перехода дело не доходит. Завершение merge, production deploy и
перевод в `done` должны происходить самостоятельными стадиями workflow, а не
финализацией разработки.

## Отмена рана

`POST /api/ci/runs/:runId/cancel` → `CiRunManager.cancel`: строка в ленте
(«Отмена рана: останавливаю шаг…»), аудит `run.cancel_requested`, `abort()` у
`AbortController` рана и снятие возможной паузы. Дальше сигнал доходит до всех
уровней исполнения, и это главное отличие от прежнего поведения:

- **Команды шага** — `signal` уже был у `executor.run` → `AgentRegistry.execStream`
  шлёт агенту `exec.cancel`.
- **Работа модели** — `runTurn` (`ci/modelHooks.ts`) слушает `ctx.signal`
  (`CiRunPrimitives.signal`), вызывает `LlmHandle.cancel()` и **сам** закрывает
  промис хода: `cancel()` в клиенте глушит `onDone/onError`, поэтому раньше
  `execute` навсегда висел на этом `await`, ран оставался `running`, а очередь
  проекта (`projectChains`) стояла до перезапуска сервера. `modelWork` возвращает
  `{ ok: false, cancelled: true }`, `attemptFix` выходит из fix-loop.
- **Процесс CLI** — `killCliChild` (`apps/llm-runner/src/cli/childKill.ts`, общий для claude и
  codex): SIGTERM, через 5 с SIGKILL. Заодно обрывается MCP-запрос remote-bash,
  и его команда на машине отменяется по `close` ответа.
- **Дерево процессов на машине** — `exec.cancel` у агента снимает **группу**
  процессов (`killProcessTree`, `apps/agent/src/exec.ts`: команда запускается
  `detached`, сигнал уходит на `-pid`; Windows — `taskkill /T`). Раньше SIGTERM
  получал только shell, а `npm ci`/тесты продолжали работать сиротами. Правка
  живёт в бандле агента — на машинах она появляется после переустановки/рестарта
  компаньона.

Ран закрывается как `cancelled` (не `failed`) на любой стадии: в очереди (шагов
не появляется вовсе), в слоте команд, в фазе модели; карточка возвращается в
`prev_column_id`. Ран **из очереди** закрывается прямо в `cancel`, не дожидаясь
своего слота: иначе он висел бы `queued` до конца чужого рана, а карточка после
«Отменить» показывала «в очереди».

Задачу отменённый ран отпускает сразу: `hasActiveRunForTask` пропускает
закрывающиеся раны (`isClosingRun` — поднятый `abort` или терминальный статус в
БД), поэтому «В очередь» сразу после «Отменить» стартует новый ран, а не отвечает
«Для этой задачи уже выполняется ран». Папку и ветку подвисший исполнитель может
держать ещё несколько секунд — новый ран не валится конфликтом изоляции, а ждёт
их освобождения (фаза «Жду освобождения рабочей директории», не дольше
`cancelGraceMs` + 1 с) и только потом сдаётся.

Сторож `guardCancel`: если `execute` не завершился за
`cancelGraceMs` (15 с, в тестах короче) после `abort`, `hardCancel` закрывает
незавершённые шаги и ран (`run.cancel_forced`), отпускает серверный слот и
**звено `projectChains`** — очередь проекта едет дальше даже с подвисшим
исполнителем. Подвисший `execute`, догребший до конца позже, ран уже не
перепишет: `finalize` не меняет статус `cancelled` ни на что другое.

## Изоляция кэша npm

Все раны идут на одной машине под одним пользователем, поэтому общий `~/.npm`
ломался, когда два `npm ci` работали одновременно: `EEXIST` при `rename` в
`_cacache/content-v2`, затем `ENOENT` на `stat` — шаг падал с кодом **254**, и
ретраи не помогали, пока кэш не чистили руками. Раннер даёт каждой задаче свой
кэш: в env шага уходят `NPM_CACHE_DIR` и `npm_config_cache` =
`$REPO_ROOT/.npm-cache/$TASK_KEY`. Каталог создаётся системным шагом «Подготовка
рабочей директории», там же `touch` (отметка «использован») и удаление кэшей, к
которым не ходили две недели. Кэш лежит **рядом** с рабочими копиями, а не внутри
рабочей директории: её сносит `is_cleanup` в конце рана, и каждый повтор качал бы
пакеты заново.

## Инфраструктурные ошибки шага

`classifyCiInfraFailure` (`ci/infraErrors.ts`) смотрит хвост вывода упавшего шага
и отличает сбой машины от ошибки задачи: повреждённый кэш npm (`EEXIST`/`ENOENT`/
`EINTEGRITY` в `_cacache`), `ENOSPC`, потерю связи с машиной и пустую рабочую копию
(`missing_dependencies`). Такой шаг **не идёт
в fix-loop** — в рабочей копии он не лечится, а модель уводит диагностику в проект
(реальный случай: три хода opus на `TAR_ENTRY_ERROR` от битого кэша). Вместо этого
в лог шага пишется диагноз с подсказкой («почистить кэш», «кэш изолирован не был»),
в аудит — `run.infra_error` с `kind`, фаза рана называет причину ярлыком из
`CI_INFRA_LABEL`, и ран падает сразу.

`missing_dependencies` требует связки двух признаков: `command not found` в выводе
**и** код 127 (свой у шага или `npm error code 127` в логе). По отдельности они не
считаются: одинокая строка встречается в выводе тестов проекта, одинокий 127 —
в чужих скриптах. Классификатор применяется не только в development-ране, но и в
раннерах Component QA и интеграционных тестов, где он и понадобился (CHAT-411:
`node_modules` снесла уборка предыдущего рана, стадия `npm run typecheck` упала за
2,5 секунды с `sh: tsc: command not found`, а ран засчитался как дефект реализации
и три круга подряд отправлял задачу на доработку исправного кода).

Сбой исполнителя приходит **исключением**, а не строкой stdout: реестр машин
отклоняет вызов с «Машина отключилась во время выполнения команды» или «Машина не
в сети», код выхода шага остаётся пустым. `runCommandStep` кладёт такое сообщение
и в `output` шага — иначе классификатор его не увидит. Признак `agent_offline`
поэтому требует обоих условий: пустой код выхода **и** сообщение в самом хвосте
вывода; тот же текст с кодом выхода или в середине лога (свои же тесты печатают
его как название кейса) остаётся ошибкой задачи. Реальный случай — ран CHAT-115:
отложенная пересборка прода пересоздала контейнер сервера посреди рана, шаг
«Удалить рабочую папку задачи» получил отключение машины, и три попытки fix-loop
ушли в исчезнувший `runner-work`.

## Стандартный пайплайн проекта

Справочник команд — это **данные** (`ci_commands` + `ci_slot_commands`), набор
и порядок задаются в UI проекта. Контракт и неизменяемый порядок стадий
`before_model → model_work → after_model → summary` заданы в
`packages/shared/src/ci.ts`, а чтение project/task-привязок с сортировкой по
`position` и их редактирование — в `apps/server/src/db/repos/ci.ts`. Стандартный
development pipeline ограничен подготовкой и публикацией ветки задачи:

**Слот «до модели»**

1. **Клонировать репозиторий задачи** — `git clone --branch $BASE_BRANCH
   --single-branch`; существующая копия с локальными правками → exit `66`
   (dirty workspace, дальше решает пользователь).
2. **Установить зависимости (npm ci)**.

Перед командами слота раннер выполняет системный bootstrap workspace. Если у машины
зарегистрирован `MachineStorage`, его существующий корень используется как `workdir`,
а скрипт идемпотентно создаёт
`projects/<project-id>/tasks/<task-id>/environments/test/temporary/repository` и
задачный npm-кэш. Checkout задачи стабилен и находится в дочернем каталоге
`repository/<task-key>`; `REPO_ROOT`, `WORKSPACE`, `NPM_CACHE_DIR` и
`npm_config_cache` строятся одной portable-функцией shared для POSIX, Termux,
macOS, Windows drive, UNC и MSYS-путей. Bootstrap не зависит от чата задачи.

Owner gate discovery is implemented in the independent `sislex/sislexa-kanban`
repository, `apps/server/src/ci/ownerRepositories.ts`, not in Core.
See `kanban:ci-qa-merge.md`, “Как owner-репозитории проходят гейт и merge одной
карточкой”. SISL-775 adds fail-closed history diagnostics before owner selection:
shallow history blocks with `shallow-history`; complete unrelated histories block
with `unrelated-histories`; missing commits, invalid identity/base and fetch
failures remain errors. A missing merge-base never means no owner changes.
The plan logs full HEAD/base SHAs and emits no partial owner plan on failure.

The SISL-771 incident was reproduced on its assigned physical MakBook M1 16
(machine `268c8eda-818b-4bbd-9cc8-2b52e225097c`). The retained owner checkout
has HEAD `7c853031318cf52622665a2666d526427b8e09f5` and origin/dev
`64805582b899d9b903fe9879ffed53f878fe4a23`, but shallow history exposes only
1 and 3 commits respectively. A separate complete clone exposes 355 and 375;
the exact SHA pair has HEAD as its merge-base. The origin and configured
owner base `dev` match; no saved owner-publication event exists for this task.
The original checkout was retained unchanged. Detailed evidence and regression
tests belong to the Kanban owner topic above.

Независимые owner-репозитории получают отдельный канонический корень
`projects/<project-id>/tasks/<task-id>/owners` через переменную
`OWNER_WORKSPACES_ROOT`; конкретный checkout обязан жить в
`<owner>/repository`, рядом с task environment, а не внутри основного `WORKSPACE`.
Shared-helper `managedOwnerWorkspacePaths` строит одинаковый layout для POSIX,
Windows drive и UNC. Это делает Git-ветку и подтверждённый remote SHA границей
переноса разработки между машинами: новая машина клонирует owner-ветку в свой
MachineStorage вместо копирования или вложения старого каталога.

Системный bootstrap до fetch и обязательный development-push повторяют один
fail-closed guard вложенных Git-репозиториев. Guard ищет `.git` ниже корня
основного checkout, допускает только зарегистрированный gitlink/submodule mode
`160000`, а для неизвестного checkout печатает относительный путь, origin, branch,
HEAD, dirty-состояние и совпадение HEAD с одноимённой remote-веткой. Ран завершается
с exit `66`; вложенные данные не удаляются, не stash'ятся и не переносятся
автоматически. Диагностика направляет восстановление в
`$OWNER_WORKSPACES_ROOT/<owner>/repository`, поэтому неопубликованный коммит
остаётся доступен для ручного merge/cherry-pick перед повтором на другой машине.

Перед запуском подготовки задачи общая рабочая копия проекта обновляет настроенную
базовую ветку только fast-forward. Fetch обязан использовать полный refspec
`refs/heads/${base}:refs/remotes/origin/${base}`, после чего merge идёт от
`refs/remotes/origin/${base}`. Фигурные скобки существенны: запись
`$base:refs` неоднозначно разбирается shell и в zsh приводила к склеенной ссылке
вида `refs/heads/mainefs/remotes/origin/main`. Local changes are stashed before fetch.
The script checks the current branch after the fetch step and switches back
to the base branch if needed.

Существующий каталог считается checkout только после успешного
`git rev-parse --is-inside-work-tree`. Для нового полного development-рана
tracked и untracked изменения сначала проверяются командой
`git status --porcelain --untracked-files=all` и останавливают подготовку с
exit `66` без удаления файлов. Чистый checkout синхронизируется с настроенной
`BASE_BRANCH` командами `git fetch origin "$BASE_BRANCH"`, checkout базовой ветки
и `git reset --hard "origin/$BASE_BRANCH"`; после этого локальный SHA обязательно
сверяется с remote SHA. `git pull` не используется. Reset допустим именно здесь,
потому что task-workspace управляется раннером и уже подтверждён как clean. Ошибка
status, синхронизации или несовпадение SHA завершает системную подготовку до
пользовательских команд и запуска модели.
Retry-from-step системную подготовку и синхронизацию не повторяет, сохраняя
результаты выполненных шагов. Пустой checkout-каталог и отсутствующие родительские
каталоги допустимы и по-прежнему передаются стандартной команде clone из
`before_model`, а непустой не-Git каталог отклоняется с exit `65`. Ошибка
создания managed-каталогов сообщает корень MachineStorage и возникает до clone.
Если MachineStorage не зарегистрирован, сохраняется legacy layout от
`project_machines.reposRoot` (или родителя `machine.path`).

На MacBook, где SSH-ключ не авторизован в GitHub, сама команда клонирования не
меняется: глобальный Git rewrite `url.https://github.com/.insteadOf git@github.com:`
преобразует GitHub SSH URL в HTTPS. Конфигурация проверена клонированием ветки
`main` репозитория `sislex/voiceAIChat`; это настройка машины, а не логика
CI-раннера.

MacBook-agent запускает команды через неинтерактивный `zsh` с системным `PATH`.
Node/npm установлены в `/usr/local/bin`, поэтому путь закреплён одновременно в
`~/.zshenv` и окружении `launchctl`. Проверка из исходного урезанного PATH
`/usr/bin:/bin:/usr/sbin:/sbin` получает `/usr/local/bin/node` v22.19.0 и
`/usr/local/bin/npm` 10.9.3; без машинной настройки шаг `npm ci` не должен
полагаться на интерактивный shell profile.

**Слот «после модели»**

3. **Закоммитить оставшиеся изменения в ветку задачи** — `checkout -B $BRANCH`,
   `add -A`, коммит `«$TASK_KEY: работа CI-рана»`. Чистое дерево допустимо:
   модель могла закоммитить работу сама. Полный скрипт хранится как
   `TASK_COMMIT_COMMAND_SCRIPT`; при открытии базы запись с устойчивым именем
   «Закоммитить работу в ветку задачи» идемпотентно обновляется до него.
   Подтверждённый инцидент CHAT-386 был не Git-ошибкой: первый exec не вернул ни
   вывода, ни exit code и завершился ровно по guard-timeout, а неизменённая команда
   затем выполнилась успешно. Поэтому только этот идемпотентный обязательный шаг
   один раз повторяется внутри той же попытки после transport-timeout; fix-loop не
   запускается. Ненулевой код реально завершившегося Git сохраняется вместе с
   выводом и обрабатывается как обычный отказ шага.
4. **Системно отправить ветку задачи в origin** — единственный обязательный push
   development-рана. `pushTaskBranch` отправляет `HEAD:refs/heads/$BRANCH` обычным
   push, затем через `git ls-remote` проверяет точное совпадение удалённого SHA и
   только после подтверждения сохраняет branch, SHA, машину и `pushed=1`.

Клон создаётся с `--single-branch` для базовой ветки, поэтому его fetch-refspec не
обязан создавать `refs/remotes/origin/<task-branch>`. Fetch конкретной task-ветки
может обновить только `FETCH_HEAD`; это не даёт локальной tracking-ссылки для
`--force-with-lease`. Если одноимённая ветка независимо появилась в origin,
системный обычный push отклоняется как non-fast-forward (`fetch first`), а ручная
попытка force-with-lease без актуального tracking-ref — как `stale info`. Безопасное
разрешение — получить удалённый commit, объединить истории и повторить обычный
push, который после merge становится fast-forward. Источники фактического
системного push — `apps/server/src/ci/runManager.ts`; команда клонирования хранится
в настройках CI проекта.

До слота выполняются работа модели и системная проверка результата модели.
Affected-check и актуализация БЗ перенесены в merge-workflow; merge и production
deploy принадлежат merge/release workflow. Cleanup в development отсутствует,
поэтому workspace сохраняется для QA, диагностики и повторной разработки.

Проверенный профиль sislexa: проект использует `main`, шаблон ветки
`feature/{task_number}-{slug}`, машину `45.135.182.251` с репозиториями в
`/root/VoiceAIChatRepos`. Гейт `npm run affected-check` имеет таймаут 30 минут,
флаг `is_test` и `available_to_model = 1`; он не входит в слот «после модели».
Точка входа `scripts/affected-check.mjs` сравнивает свой URL с
`pathToFileURL(process.argv[1]).href`: это сохраняет запуск гейта из рабочей
папки с не-ASCII символами в пути. Сравнение с шаблоном `` `file://${process.argv[1]}` ``
было ложным всегда, потому что слаг рабочей папки берётся из русского заголовка
задачи: `main()` не вызывался, `npm run affected-check` выходил с кодом 0 и пустым
выводом, и гейт рана не проверял ничего. Так в `main` попали пять красных тестов
(раны CHAT-112, CHAT-114, CHAT-115) и зависание `UsersAdmin.dom.test.tsx`, из-за
которого ui-набор не доходил до конца (см. [ui.md](../ui.md), про пустые пропсы по
умолчанию). Замер после починки: полный гейт монорепо (typecheck + все тесты, 2679
тестов) — **около 9 минут** на этой машине, так что таймаут 30 минут — это запас
втрое, а не предел.

При двух параллельных пакетных гейтах `affected-check` ограничивает внутренний
пул каждого Vitest. Для Vitest 2.x обязательно передавать согласованную пару
`--minWorkers=1 --maxWorkers=1`: один `--maxWorkers=1` при вычисленном по CPU
минимуме может дать JSON с `success:true`, но нулём suites и кодом выхода 1.
Аргументы формирует `packageArgs`, их инвариант покрыт
`scripts/affected-check.test.mjs`.

Коммит и единственный системный push development-ветки недоступны модели и
обязательны. Интеграционные операции не создают шагов development-ленты.

Команды справочника, включая гейт, модель получает MCP-инструментом только при
`available_to_model = 1`; `is_cleanup` и встроенная БЗ всегда исключены.
Вызов команды создаёт вложенный шаг ленты и учитывается в общем лимите
`maxModelCommandCalls` (дефолт 20), поэтому лимит оставляет место для `npm ci` и
самопроверки.

Внутри модельного хода исходники читаются специализированным remote-MCP
инструментом `read` (оконно, с номерами строк), ищутся через `grep`, а точечные
замены выполняются `edit`. Директива рана прямо запрещает использовать `bash`
для чтения файлов и правок heredoc; `bash` остаётся для команд вроде `git`,
`npm` и шагов проверки. Все файловые пути считаются относительно workspace
рана. В plan-фазе `read`/`grep` работают, а `edit` отклоняется.

Обычные файловые операции remote-MCP не дают произвольного доступа к файловой
системе машины. `remotePath` в `apps/server/src/mcp/remoteBashMcp.ts` разрешает
относительный путь от `cwd` и абсолютный путь только внутри `cwd` либо явно
переданных сервером URL-параметров `root`; `..`, системный корень и выход за эти
границы отклоняются до `MachinesService.fsRead`. Дополнительные корни действуют
только для выбранной машины хода: при адресации другой машины проекта её cwd
берётся из настройки папки проекта, но `root` к ней не переносится. Поэтому
исторический приватный журнал вне области рана нельзя читать обычным `read` за
счёт выбора другой машины или абсолютного пути.

## Актуализация базы знаний (общий код merge-workflow)

Строка справочника `ci_commands.builtin = 'kb_update'` сохраняется для истории,
но миграция удаляет её из development-слотов. Проверенная реализация
`ci/modelHooks.ts` + `kb/codeUpdate.ts` переиспользуется обязательной стадией
`MergeRunManager.kb_update`; модель как CI-инструмент её не видит.

Сервер проверяет корень постоянного merge-клона, а `KB_DIFF_SCRIPT` получает
`KB_BASE_REF` зафиксированного target SHA. Поэтому контекст — итоговый merged
tree относительно target, а не незакоммиченный development workspace.
The writable Core prompt requests a new `kb:fragment` file for each affected
topic, a separate `touch` review, a journal entry and `kb:check`. The integrator
owns folding. The model returns project articles as JSON for `db.saveKbDocument`.

Финальный контракт `kb_update` — один объект с обязательными полями `note:
string`, `nothingToUpdate: boolean`, `topics: string[]` и `documents: array`;
каждый документ целиком задаёт `id` (строка, пустая для новой статьи), `title`,
допустимый `kind`, `tags`, `areas` и `body`. Необязательных полей у контракта
нет, и лишние поля не игнорируются: неизвестный ключ в корне или в документе —
такая же ошибка, как отсутствующий обязательный. Капы прежние (`MAX_DOCUMENTS`
= 12 статей, `MAX_BODY_CHARS` = 24 000 символов тела): превышение числа статей
отклоняет ответ целиком, слишком длинное тело сервер обрезает с пометкой.

Разбор (`parseKbUpdateOutput`) — это два независимых этапа, и это главное
отличие от прежней реализации. Транспортный `extractKbUpdateJson` сначала
пробует разобрать весь ответ как чистый JSON и только при неудаче ищет
fenced-блоки: принимается единственный блок с меткой `json` либо единственный
блок без метки, содержимое которого начинается с `{` и содержит ключ контракта.
Поиск «от первой до последней фигурной скобки» не применяется намеренно — это он
раньше подбирал JSON из отчёта модели. Несколько подходящих блоков — отказ по
неоднозначности, а не догадка о том, какой из них финальный. Практический смысл:
обычный текстовый отчёт перед единственным ```` ```json ````-блоком и хвост после
него — валидный ответ, а не «ответ неразборчив».

Структурная валидация (`validateKbUpdateJson`) проверяет уже извлечённое
значение и целиком проходит до первой записи в БД. Проверяются корень-объект,
типы всех обязательных полей, `topics` как массив непустых строк, каждый
документ по всем полям и согласованность флага: `nothingToUpdate=true` допустим
только при пустых `topics` и `documents`, а `false` требует хотя бы один
документ. Молчаливого отбрасывания плохих документов больше нет — невалидность
одного отменяет сохранение всего набора, так что повторный merge начинает с
чистого состояния.

Диагностика различает четыре причины отказа через `KbUpdateParseError.code`:
`json_not_found`, `ambiguous_json`, `invalid_json`, `invalid_contract`. Хук
пишет полную причину с путём поля (например, `documents[1].title`) в
технический лог стадии через `log()`, а наружу возвращает короткое сообщение
своей категории — текст ответа модели в UI не попадает.

Для `json_not_found`, `invalid_json` и `invalid_contract` хук делает ровно один
короткий repair-ход через `sessionId` основного хода. Он использует тот же
`stageRunner` и общий `AbortSignal` стадии, поэтому расход агрегируется как второй
ход `kb_update`, а таймер не перезапускается. Repair получает буквальную схему
контракта и правила согласованности, выполняется с `executionDisabled` без remote,
KB и CI MCP и не может читать или менять проект. `ambiguous_json` остаётся
fail-closed; без `sessionId` независимый ход не создаётся. Ответы двух ходов не
объединяются: только полностью валидный repair-объект допускает последующую
запись всех документов. Таймаут и отмена гасят открытый repair тем же способом,
что основной ход; существующая политика сохранения уже сделанных файловых тем
`docs/kb` при таймауте не меняется.

Третьего хода не бывает ни при каком исходе. Repair вызывает `stageRunner` с
выключенным фолбэком на модель рана (`allowModelFallback = false`): пустой ответ
стадийной модели здесь не повторяется на модели разработки, иначе повтор ушёл бы
в новую сессию без контекста исследования. Невалидный или оборванный repair —
конец стадии. Stdout repair-хода в ленту не транслируется вовсе (в `ctx.log`
уходит только поток `system`), поэтому сырой текст второй попытки не может
просочиться в UI даже при провале разбора. Наружу стадия отдаёт фиксированные
строки: успех получает префикс «Финальный JSON восстановлен дополнительным
запросом» перед обычным резюме, отказы — «Модель повторно не вернула корректный
JSON…», «Repair финального ответа не выполнен: сессия модели недоступна» и
«Repair финального ответа не завершён до таймаута». Технический лог, наоборот,
подробен: код и текст исходной ошибки, факт запуска и наличие `sessionId`,
длительность хода в миллисекундах, код ошибки repair и итог. Отдельной
development-операции repair не создаёт — оба хода идут через тот же
`stageRunner`, поэтому токены, стоимость и длительность ложатся двумя строками
расхода в метрику стадии `kb_update`.

Второй вход шага, наравне с дифом, — **пробелы базы знаний за ран**
(`collectKbGaps`): вопросы, на которые база не ответила или ответила неполно.
Источников два, и они закрывают разные дыры. Названные самой моделью приходят
блоком `kb-gaps` из её ответа (`parseKbGaps`, `db.addCiRunKbGaps`) и несут уже
найденный по коду ответ. Обращения со статусом `empty`/`error` берутся из
телеметрии (`db.kbUsageRunGaps`) — они видны, даже если модель про блок забыла;
ответа у них нет, и шаг ищет его в коде рабочей копии. Вопрос, который позже
ВСЁ ЖЕ был отвечен тем же текстом, из списка выпадает: там была неудачная
попытка, а не пробел. Дубли снимаются дважды — ключом `(ран, вопрос)` в
`ci_run_kb_gaps` (повтор берёт более полный ответ, сохраняя порядок первого появления) и отбрасыванием уже названных
вопросов при сборке списка. В промпте (`gapsBlock`) каждый пункт обязан стать
правкой того раздела, где эти сведения искали: сначала сверка с кодом, потом
дополнение существующего раздела, а неподтверждённое не пишется вовсе —
незакрытый пробел дешевле записанной догадки.

Ход шага идёт на модели стадии `kb_update` (дефолт — `sonnet`, см. «Модель в
цикле»): сверять диф с текстом статей на модели разработки — 14% цены рана за
работу другого класса. Замер opus против sonnet на одном дифе — ниже, в «Замере
расхода».

Стадия обязательна для merge: ошибка корня, дифа, модели, разбора или сохранения
останавливает ран до push. При таймауте валидные файловые темы разрешают
продолжение, но проектные статьи без структурированного ответа не сохраняются;
без файловых изменений таймаут остаётся ошибкой.

Лента CI-рана — служебные данные сервера и UI, а не MCP-инструмент модели: ей
доступны `remote-bash` для рабочей копии и опубликованные команды CI, но отдельного
API для чтения ленты задачи или CI-рана нет. Разбирать историю конкретного рана
можно через UI либо серверные REST-эндпоинты (например, `kb-usage` ниже), а не
ожидать её среди инструментов модели. Пустой диф И отсутствие
пробелов — успех с записью «нечего обновлять», хода модели при этом нет вовсе;
пустой диф с пробелами ход делает (ран мог быть исследованием, у которого база не
ответила) и в промпте честно говорит, что изменений кода нет.

Ручной фолбэк — «Исследовать проект» с телом `{ sinceSha }` (`kb/research.ts`):
тот же промпт (`kbUpdatePrompt`), но диф модель собирает сама и файлы не правит —
рабочая копия проекта общая для чат-сессий. Разбор ответа у него другой:
research остался на прежнем терпимом `parseResearchOutput`/`parseModelDocuments`
(`kb/modelDocs.ts`) — тот подставляет `kind: 'subsystem'` по умолчанию, молча
отбрасывает статьи без заголовка или тела и всё ещё ищет JSON регуляркой по
скобкам. Строгий контракт с атомарным сохранением действует только на стадии
`kb_update`; при правке `modelDocs.ts` нужно помнить, что у двух путей теперь
разная политика ошибок при одном формате ответа.

## Режим запуска и глубина уточнений

`CiLlmConfig` несёт не только `provider`/`model`, но и `mode` (`plan`|`development`),
`clarifyLevel` (`none`|`few`|`medium`|`detailed`) и `clarifyMax` (1..30, только для
`detailed`); бюджет вопросов считает `clarifyBudget()`. Конфигурация задачи
наследуется от проекта и `DEFAULT_CI_LLM_CONFIG` (`resolveTaskLlmConfig`), правится
в `CiTaskSettings` и `CiProjectDefaults`; при обычном запуске раннер берёт
`provider`/`model` из пользовательских настроек, а из CI-конфига — режим и
уточнения. Окно запуска новой задачи по умолчанию показывает пару из этих настроек
и отправляет выбранные `provider`/`model` разовым параметром `POST …/ci/run`; эта
пара фиксируется в `ci_runs.llm_provider/llm_model`, не меняя настройку карточки.
Тот же запрос принимает разовый `{ mode }`.

## Пауза рана: вопросы модели и одобрение плана

Один механизм на оба случая — таблица `ci_interactions` (`kind: clarify|plan_approval`)
и нетерминальный статус рана `awaiting_input`. Работа модели (`modelWork`) —
фазовый цикл ходов CLI в **одной сессии**: `runTurn` захватывает `onSession`, и
следующий ход идёт с `--resume`/`codex resume`. В режиме `plan` первый ход идёт
**не** в CLI-режиме `plan` (он глушит MCP целиком — «Cannot call mcp__remote__bash
while in plan mode», а рабочая копия доступна модели только через remote MCP), а в
`permissionMode: 'default'` с белым списком инструментов: правки файлов CLI отклоняет
сам, remote-bash подключается с `&ro=1` (только чтение, `mcp/planMode.ts`), команды
CI-справочника в план-фазе не публикуются. Ветка план-фазы в `modelHooks.ts`
пересобирает `remote` вручную, поле за полем (`mcpUrl` с `&ro=1`, `agentName`,
`projectMachines`), а не берёт готовый `base.remote` целиком — это единственный
способ снять `ciMcpUrl`. Поэтому любое новое поле `LlmRequest['remote']`
(`packages/shared/src/llm.ts`) без явного переноса в эту ветку молча пропадает
именно в фазе плана, а не в развитии. Затем гейт `askPlanApproval`: `approved`
переводит тот же диалог в `acceptEdits` (слот «после» и резюме идут как обычно), `rework` даёт
модели комментарий и новый план, отсутствие решения (таймаут/отмена) завершает ран
как `cancelled` без слота «после». Уточняющие вопросы разбираются существующим
`parseQuestions` из `@shared/questions` — нового формата нет.

## Восстановление CI после рестарта

При старте `buildServer` вызывает `CiRunManager.reconcile()`. Ран прошлого
процесса со статусом `queued` и пустым `started_at` сохраняется в очереди нового
менеджера; пока он снова ждёт слот, карточка защищённо возвращается в
`prev_column_id`, а перед фактическим началом — в `run_column_id`. Начатые
`running`/`awaiting_input` раны не продолжаются вслепую: они получают
терминальный статус `interrupted`, фазу «Прерван перезапуском сервера»,
незавершённый активный шаг — `interrupted`, будущие шаги — `skipped`, а ожидание
ответа снимается. Так рестарт отличим от ошибки задачи, и незапущенная работа не
залипает в Development.

Ожидание **отпускает серверный слот** (`releaseSlot`/`acquireSlot` вокруг await):
одобрение плана может длиться часами, а `maxConcurrentRuns` по умолчанию 2. Слот
привязан к рану (`RunSlot`), а не к вызову: если ран за время паузы закрыли
(в том числе сторожевым таймаутом отмены), зомби-`execute` слот обратно не
берёт — иначе лимит утекал бы по слоту на ран. Лимит ожидания —
`CiGlobalSettings.interactionWaitMs` (30 мин, `0` — без лимита); по таймауту
для `clarify` модель продолжает без уточнений, для гейта плана ран отменяется.

Вопрос дублируется в **связанный чат задачи** обычным AI-сообщением с блоком
```` ```questions ```` и меткой `TurnMeta.ciInteraction` — `ChatColumn` рисует его
готовым `QuestionsForm`, нового UI в чате нет. Ответить можно из ленты или из чата,
побеждает первый (`answerCiInteraction` обновляет строку только пока она `pending`,
повторный ответ — 409). Сервер дописывает ответ репликой в тот же чат.
REST — `POST /api/ci/runs/:runId/interactions/:id`, WS — `ci.interaction`,
`CiRunDetail.interactions` нужен для реплея после reload.

## Резюме рана в связанном чате

Шаг «Резюме модели» не только пишется в лог рана, но и уходит **отдельным
AI-сообщением в связанный чат задачи** (`postSummaryToChat` в `CiRunManagerDeps`,
проводка — в `server.ts`): работу обсуждают в чате, а лента рана служебная и
перекрывается следующим запуском. Текст = шапка `Резюме по задаче <PRJ-N> · <заголовок>`
плюс текст модели; метка `TurnMeta.ciRunSummary = { runId }` отличает его от ответа
хода. Сообщение появляется при любом исходе, где шаг резюме вообще выполнялся
(в том числе при упавшем слоте «после»); отмена рана резюме не даёт. Чат удалён —
`addMessage` бросает, дep возвращает `null`, ран это не роняет.

Кадр `chat.message` (`{ conversationId, message }`) рассылается тем же каналом,
что события рана (`CiRunManager.subscribe` → `session.ts` → сокеты владельца), мост —
`window.ci.onChatMessage`, стор — `applyChatMessage` (дописывает через
`appendPersisted`, только если этот чат открыт; дубли по `id` отбрасываются).
Имя нового связанного чата — «Задача <заголовок>», см. [projects.md](../projects.md).

## Модель в цикле

`createCiModelHooks` (`ci/modelHooks.ts`) на инъектируемом `LlmClient`: работа
модели (remote-bash MCP строго в корне клонированного репозитория
`{repos_root}/{project}/{task_number}`, а не в родительском каталоге проекта,
многоходовый цикл с паузами, предел `MAX_MODEL_TURNS`), резюме, fix-loop (диагноз→правка→повтор
упавшего шага, лимиты `maxFixAttempts`/`fixTimeLimitMs`, предложения по правке
скрипта). URL для `remote-bash`, `ci-commands` и `kb` сервер теперь строит одной
функцией `buildPublicMcpUrl` (`apps/server/src/mcp/publicBase.ts`): с
`VC_MCP_PUBLIC_BASE` исполнитель получает публичный адрес Fastify вроде
`http://voicechat:8787/...`, без env остаётся loopback `http://127.0.0.1:<PORT>`.
Это убирает захардкоженный `127.0.0.1` из кода, но сохраняет старое поведение в
dev и Vitest.

**Базовая модель и исполнитель рана — пользовательские.** При старте
`CiRunManager` фиксирует в `ci_runs` provider, model и разрешённый для роли
`llmEngineId` из `Settings` пользователя, который запустил задачу. Сохранённые
CI-конфиги проекта/карточки задают только режим и параметры уточнений; они не
переопределяют пользовательский выбор LLM. **Модель назначается на стадию, а не
на ран.** `modelFor(ctx, stage)` спрашивает
`resolveCiStageModel` (`shared/src/ci.ts`) с настройкой `ci_settings.stage_models`
(JSON `CiStageModels`, ключи — те же `CiUsageKind`, что у строк расхода:
`model_work`/`fix`/`kb_update`/`summary`). Пустое значение стадии — модель рана,
и разработка с fix-loop по умолчанию именно на ней: экономия там означает худший
код, а он дороже сэкономленного. Дефолт `DEFAULT_CI_STAGE_MODELS` — `kb_update`
на `sonnet`, `summary` на `haiku`: по замеру CHAT-70 актуализация базы знаний
стоила $2.75 и 6.9 минуты (14% цены рана), резюме — ещё $0.11, а сверка дифа с
текстом статей и пересказ шагов — работа не того класса, что разработка. Старая
строка настроек читается как дефолт кода (колонка пустая), поэтому обновление
включает экономию само. Правится настройка в «Глобальных настройках CI» селектом
на стадию («Модель рана» = пусто, список общий для обоих движков); тело
`PUT /api/ci/settings` сливается с текущими стадиями и чистится
`normCiStageModels` — патч на одну стадию не сбрасывает соседние, а чужие ключи и
не-строки в БД не попадают.

**Недоступная модель стадии ран не роняет.** Проверок две. Статическая —
`ciModelKnown`: реестр исполнителей моделей не перечисляет, поэтому единственное,
что можно проверить, — знает ли алиас сам CLI (`default`/`opus`/`fable`/`sonnet`
/`haiku` с необязательными `claude-` и `[1m]`, у codex — `CODEX_MODELS`);
claude-алиас в codex-ране и опечатка молча превращаются в модель рана.
Динамическая — `stageRunner`: если ход упал ПУСТЫМ (ни текста, ни расхода — так
выглядит CLI, который не смог начать), стадия повторяется на модели рана ровно
один раз, с записью в ленту. Откат помнится до конца вызова хука, поэтому
следующий ход диалога и следующая попытка fix-loop к сломанной модели уже не
ходят. Настоящую ошибку работы модели повторять на другой незачем — её признак
как раз в том, что ход что-то сказал.

**Модель сама проверяет результат перед завершением.** Промпт разработки
(и фазы после одобрения плана) требует запускать `npm run gate:fast`: он берёт diff
текущего worktree от `HEAD`, запускает `vitest related` и typecheck только для
затронутых пакетов, сохраняя полный пакетный fallback для shared-контрактов,
конфигов, схем и миграций. Полные `npm run affected-check`, `npm run gate` и сырой
`npm test` на development-этапе модели прямо запрещены: полный прогон принадлежит
следующим шагам workflow. Модель не должна отдавать работу с падающими быстрыми
проверками. Vitest-скрипты пакетов запускаются с `--silent`: прямой прогон остаётся
пригоден для диагностики (падения видны), но штатные React-предупреждения не
засоряют вывод. Команды справочника
публикуются инструментом `mcp__ci__run_command` по `available_to_model`;
проверочный признак `is_test` и текст команды их больше не отсекают. Поэтому
вызов гейта создаёт вложенный `model_command` с логом в ленте рана. Миграция
для прежнего штатного гейта `npm run typecheck && npm test` меняет скрипт на
`npm run affected-check`, сохраняет `is_test = 1` и включает
`available_to_model = 1`.

Быстрый этап гейта (`startRelatedTest` в `scripts/affected-check.mjs`) зовёт
`npx vitest related <файлы> --run` **в папке пакета**, а не через его npm-скрипт.
Причина в CLI vitest 2.x: `related` там — подкоманда
(`cli.command("related [...filters]")`), а скрипт `test` каждого пакета — это
`vitest run`, поэтому прежний `npm test -- --related …` разворачивался в
`vitest run --related` и падал с «Unknown option `--related`». Быстрый этап валил
`npm run affected-check` на любой правке кода, и заметно это было только вне
рана: в ленте шага «Запустить проверки затронутых пакетов» от `affected-check.mjs`
остаётся один заголовок npm — его собственный stdout туда не попадает.

**Fix-loop идёт тем же диалогом и получает свежую диагностику.**
`sessionId` работы модели менеджер держит в `modelSessions` (runId → id
сессии CLI), а также сохраняет в `ci_runs.model_session_id`. Поэтому
`attemptFix` продолжает тот же CLI-диалог через `--resume` не только между
попытками, но и после повторного входа менеджера в сохранённый ран. Последний
контекст падения хранится в `ci_runs.fix_context_json`: id шага, свежий хвост
лога и разобранные `CiTestFailure`. После каждого полного повтора упавшей
команды контекст заменяется его новым выводом; следующая попытка больше не видит
первоначальный устаревший лог. Успешный повтор очищает контекст.

Хвост обычного упавшего шага — 2000 символов, шага-проверки — 20 000
(`CiFixContext.isTestStep`, `tryFix` берёт 400 последних строк вместо 40).
`parseCiTestFailures` извлекает из вывода Vitest/Jest/npm пакет, файл, имя теста,
команду и сообщение; исходный хвост остаётся рядом как страховка для незнакомого
формата.

Во время каждой попытки fix-loop модель получает отдельный MCP-инструмент
`mcp__ci__run_targeted_tests`. Он принимает только конкретную точечную команду
с путём `*.test.*`/`*.spec.*` или фильтром имени теста, запрещает shell-
операторы и полный gate/typecheck/lint/build и допускает не более трёх запусков
за попытку. Точечные проверки создают вложенные шаги `model_command`, но не
расходуют `maxFixAttempts`: попытка считается только после обязательного полного
повтора исходного упавшего шага. Для каждой `CiFixAttempt` база и API сохраняют
диагноз, действие, изменённые файлы, структурированные падения, точечные прогоны
и исход полного повтора; `RunFeed` показывает эти данные в ленте.
Ослаблять гейт ради обхода ошибки промпт fix-loop по-прежнему запрещает.

Остальные команды справочника доступны модели как MCP-инструмент
`mcp__ci__run_command` (`ci/ciCommandsMcp.ts`, брокер `ciToolBroker` по токену
рана; лимит `maxModelCommandCalls` и `is_cleanup` исключены). Каждый
вызов — вложенный шаг ленты. Удалённый workspace передаётся только через
`remote.mcpUrl`; его хостовый путь нельзя задавать как локальный
`LlmRequest.cwd`, потому что CLI запускается внутри server-контейнера. Командные
шаги стартуют из каталога проекта и сами делают `cd $SLUG`, где для новых задач
`SLUG` равен стабильному номеру задачи. Поэтому раннер держит два пути: родитель
для скриптов и корень клона `{repos_root}/{project}/{task_number}` для модели,
fix-loop и KB-update. После слота «до» системный шаг выполняет
`git rev-parse --show-toplevel` именно в корне клона; если clone-скрипт положил
репозиторий не туда или ничего не создал, модель не стартует, ран становится
`failed`, а карточка возвращается в исходную колонку — пустой ответ модели больше
не может доехать до ложного merge/success.
Ошибка `model_work` останавливает ран до after-слота и сохраняет workspace. В `RunFeed`
можно выбрать Claude/Codex и модель, затем повторить с `model_work`; подготовительные
команды не запускаются повторно, выбранные provider/model сохраняются в ране и аудите.
Меню там — те же `CLAUDE_MODELS`/`CODEX_MODELS`, что в настройках, плюс отдельный
пункт для сохранённой модели, которой в меню нет, включая пустую codex-модель
(«По умолчанию (из codex)», ран уходит без `-m`). Без этого пункта селект показал бы
первый пункт списка, а повтор ушёл бы с моделью, которую никто не выбирал.

## База знаний в работе модели

Модель рана исследует проект по задаче через базу знаний, а не идёт сразу в код.
Режим задаёт настройка ПРОЕКТА `ci_kb_context_mode` (`auto` | `manual` | `off`,
дефолт `auto`) — не режим связанного чата: ран про проект, а не про переписку.
На старте режим снимается в `ci_runs.kb_context_mode`, поэтому смена настройки
действует со следующего рана, а идущий доживает в своём режиме (и лента честно
показывает, в каком он работал).

В `auto` сервер подмешивает в задание блок контекста по заголовку, описанию и
критериям приёмки задачи — тем же `kb/autoContext.ts`, что и ход чата (порог
уверенности и формат разделов общие; см. [kb-usage](kb-usage.md)). Плюс к этому
в задание уходит `kbRunDirective`: «сначала база знаний, потом код». В `manual`
авто-контекста нет, формулировка усиленная — инструменты единственный путь к базе.
`VC_KB_TOOL=off` глушит инструменты и здесь.

Инструменты `mcp__kb__*` подключаются к работе модели, fix-loop и резюме — в том
числе в фазе «план» и в ходе без машины: база read-only и от агента не зависит.
Токен хода выдаёт `kbToolBroker` и снимает `withKbTools` во всех выходах,
включая отмену рана и убийство CLI: живой токен после отмены — это чтение базы
от имени закончившегося рана.

Обратная половина требования — **пробел базы знаний обязан стать записью**. К
`kbRunDirective` пришиты `KB_GAP_RULE` (общее правило, оно же в системном хинте
`kbToolHint`, см. [llm.md](../llm.md)) и `KB_GAPS_HINT` — формат блока
`kb-gaps`: в ране модель в базу не пишет сама, поэтому закрытый пробел она
обязана НАЗВАТЬ. Блок снимается с КАЖДОГО хода работы модели (`recordKbGaps`:
пробел закрывается и в исследовании, и в ответе на уточнение, и в плане) и с
каждой попытки fix-loop — правка чужого падения такое же исследование проекта,
поэтому её промпт тоже несёт формат блока. Дальше пробелы уезжают в шаг
«Актуализировать базу знаний» (выше). Потеря пробела ран не валит: запись
обёрнута в try/catch, как метрика.

Телеметрия идёт через тот же `createKbUsageTracker` с `conversationId` связанного
чата рана и новыми `ci_run_id` / `ci_step_id`. Нет чата — база работает, метрика
молча пропускается. Ни поиск по базе, ни запись метрики не имеют права уронить
ран: любая беда превращается в обращение со статусом `error`. Отчёты —
`GET /api/ci/runs/:runId/kb-usage` (лента рана) и
`GET /api/projects/:id/tasks/:taskId/kb-usage` (модалка задачи), гейт у обоих —
членство в проекте (чужому 404). Итог рана попадает в резюме строкой
«БЗ: N обращений, M разделов, ≈K токенов; пригодились H из D (P%)» — долю
`kbSummaryLine` считает сам, прямо перед отправкой резюме: `finalize` со своим
пересчётом случится позже, а счётчик разделов без доли не сообщает главного.
Рядом отдельной строкой `База знаний:` уходит исход встроенного шага
«Актуализировать базу знаний»: на успехе — темы и статьи из
`formatKbUpdateSummary`, на ошибке — её причина. Исход сохраняется до резюме,
поэтому доезжает и когда следующий after-слот упал.

## Состояние задачи на доске

### Подписи и действия запуска

Перетаскивание карточки из `ready` в `development` само ставит ран в очередь —
см. «Автозапуск при переносе Ready for Development → Development» выше. Явные
действия зависят от поверхности и стадии. В открытой карточке обычный запуск
подписан «В очередь», во время запроса — «Добавляем в очередь…»; рядом доступно
«Параллельно» с запуском сразу, минуя общую очередь. На канбан-карточке `ready`
остаётся только «В очередь», а обе кнопки могут появиться только в
`development`/`custom`; backlog, preparation, QA, awaiting_merge, merge, done,
cancelled и decision_required запуск разработки не предлагают. Реализации и
подсказки находятся в `packages/ui/src/components/kanban/TaskCard.tsx` и
`TaskModal.tsx`.

Локальное состояние `launching` допускает только один запрос запуска с каждой
поверхности: во время обычного или параллельного запроса доступные кнопки
заблокированы, после завершения Promise блокировка снимается. Общий
`canStartCiRun` по-прежнему запрещает новый запуск при любом активном статусе,
а отдельный `canStartParallelCiRun` разрешает действие для `queued`, чтобы
продвинуть существующий ран; при `running` и `awaiting_input` кнопки нет.
Это действует и для устаревшего UI-снимка сразу после автоматического переноса
задачи: если сводка ещё показывает `queued`, карточка и модалка уже предлагают
«Параллельно». Серверная атомарная проверка остаётся окончательной защитой от
повторного или сетевого запроса. После создания обычного рана
`ciStatusLabel` показывает «в очереди», при работе — «выполняется», при паузе
модели — «ждёт ответа»; после терминального результата запуск снова доступен
только на разрешённых стадиях.
Строки действий карточки и модалки переносятся (`flex-wrap`), а на мобильной
ширине кнопки не меньше 40 px; модалка занимает доступное место без
горизонтального скролла (`packages/ui/src/styles/app.css`,
`packages/ui/src/components/ci/ciFormat.ts`).

Средняя часть `TaskCard` теперь взаимоисключающая и выбирается по
`columnSemanticType`, а общими остаются шапка и подвал. `backlog` показывает
метки, прогресс подзадач и «Начать подготовку»; `preparation` — статус/ошибку,
«Подробнее» и при возможности повтор; `ready` — навыки, машину и «В очередь»;
`development`/`custom` — статус рана, этап, шаг, длительность, тонкую полосу и
«Ленту рана» без ETA-заглушки, движка и модели. QA-типы показывают название
проверки, нормализованный вердикт и ссылку на ленту без development-панели.
`awaiting_merge` при разрешённом старте показывает ветку и «Мерж», `merge` —
ветку и состояние мержа; кнопок запуска разработки там нет. `done` оставляет
одну строку из ветки, даты и ссылки «Ран»; `cancelled` и
`decision_required` — только причину остановки. Источник разветвления —
`packages/ui/src/components/kanban/TaskCard.tsx`, контракт закреплён
`TaskCard.dom.test.tsx`.

Для `done` дополнительно скрыты CI-панель и progressbar, «Текущий этап»,
ETA, данные движка/модели, кнопки запуска, индикатор прошлой ошибки и стрелки
перехода. Класс `jcard--compact` ограничивает карточку высотой 90 px; заголовок
во всех стадиях обрезается до двух строк и сохраняет полный текст в `title`.
CI-пульс и preview-подсветка вычисляются только для
`development`/`custom`, поэтому QA, merge и Done не наследуют визуальное
состояние старого development-рана. Стили находятся в
`packages/ui/src/styles/app.css`.

В настройках выбранной машины отдельная кнопка сохраняет подпись «Запустить на
этой машине сейчас» и подсказку «Запустить или продвинуть ожидающий ран на
выбранной машине» (`packages/ui/src/components/ci/CiTaskSettings.tsx`). Семантика
продвижения существующего queued-рана описана выше в «Параллельных ранах».

Снапшот доски несёт на каждой задаче серверный `latestRunResult`.
`VoiceChatDb.latestTaskRunResult` выбирает последний актуальный процесс среди
подготовки задачи, development, QA-этапов, Component QA, integration tests,
подготовки ручного QA, manual QA и merge. Нормализованный контракт и единственная
таблица соответствия исходов находятся в `packages/shared/src/projects.ts`: UI
принимает решение по `outcome`, а не по тексту лога или названию стадии.
`failed`, `blocked`, `timeout` и неизвестные терминальные статусы fail-closed
относятся к `failure`; `cancelled` нейтрален, а `skipped` и `stale` относятся
к пропущенному результату. Отсутствие результата означает отсутствие ошибки.

Новый подтверждённый старт сразу становится актуальным и вытесняет старую
ошибку; при одинаковом времени создания активный процесс имеет приоритет. Если
старт не создал запись, прежний результат не меняется. Сервер публикует
`board.update` при старте и терминальном исходе подключённых workflow-ранов,
поэтому тот же признак восстанавливается при загрузке и обновляется после
переподключения. Точки публикации для QA находятся в
`apps/server/src/routes/qa.ts`, `apps/server/src/ci/componentQa.ts` и
`apps/server/src/ci/integrationTests.ts`.

`TaskCard` при `outcome=failure` получает статичную красную рамку через
`box-shadow`, которая не влияет на геометрию и порядок доски, и доступную кнопку
«Последний этап завершился с ошибкой». Кнопка открывает вкладку ленты,
соответствующую `kind` результата; маршрутизация вкладок типизирована
`TaskModalTab` в `packages/ui/src/components/kanban/TaskModal.tsx`. Для active,
success, cancelled, skipped и отсутствующего результата общей красной рамки нет.
Legacy-пульс только development CI по-прежнему вычисляют хелперы
`packages/shared/src/ci.ts`; общий признак последней ошибки от него не зависит.

При финализации рана считается ещё и попадание навигации БЗ в последующее
исследование кода. `relatedFiles` (`areas` документа) сохраняются снимком в
`kb_usage_sections`; открытые моделью файлы извлекаются прежде всего из аргументов
`read`/`grep`/`edit` в `ci_run_logs`, а для старых клиентов — из bash-команд
`cat`/`sed`/`head`/`tail`/`grep`. Для каждого выданного раздела проверяется,
открыт ли хотя бы один связанный файл. В `ci_run_kb_metrics` остаётся только
агрегат: выдано разделов, попало разделов и доля — второй список файлов не
дублируется. Если разделов или логов нет, ран не падает: метрика остаётся пустой.

- `isActiveCiStatus(status)` — `queued`/`running`/`awaiting_input`. Пока активен,
  кнопка «В очередь» скрыта и на карточке, и в модалке: остаётся «Лента рана» /
  «Ответить модели».
- `canStartCiRun(summary)` — то же правило со стороны кнопки: запуск доступен,
  если рана не было или он завершён (`success`/`failed`/`interrupted`/`cancelled`/
  `timeout`, а также `skipped`). Но карточка в колонке с semantic type `done` не предлагает
  «В очередь» ни на доске, ни в модалке: это завершённый результат, а не точка
  повторного запуска. В остальных колонках завершённый ран запуску не мешает:
  «В очередь» стартует **новый полный** ран (продолжить прошлый — «Повторить с
  упавшего шага» в ленте). После рестарта `CiRunManager.reconcile()` повторно
  ставит незапущенные раны в очередь, а уже начатые закрывает как `interrupted`
  с причиной рестарта (выше, про переживание процесса).
- Сводка на карточке выбирается единым серверным селектором
  `taskCiDisplaySummary`, который используют доска, модалка, Sidebar и связанный
  чат. Активный ран всегда главный независимо от колонки. При финализации в
  `terminal_column_id` сохраняется текущий этап, а `run_column_id` хранит
  колонку, занятую раннером. Ошибка, таймаут или отмена релевантны только пока
  текущая колонка совпадает со снимком завершения; ручной перенос скрывает их с
  поверхностей, не меняя историю.
- Отменённая или пропущенная повторная попытка не вытесняет предыдущий успех:
  `CiRunSummary` передаёт основной результат и `latestAttempt` отдельно.
  Поэтому для `success → cancelled` основной лозенг остаётся успешным, рядом
  показывается «Последняя попытка отменена» со ссылкой на её ленту. Все раны
  остаются в неизменяемой истории. Тай-брейк порядка — `created_at, rowid`.
- Rollback в `prev_column_id` выполняется только если карточка всё ещё находится
  в `run_column_id` этого рана и её не занял более новый активный ран. Ручной
  перенос во время выполнения имеет приоритет и отменой не перезаписывается.
  `ciSummaryForTask` остаётся защитой для старых/stale payload в UI.
- `ciCardPulse(summary)` → `running` | `fixing` | `awaiting` | `failed` | `done` |
  `null` → класс `jcard--ci-*` и анимация в `app.css`: ран идёт — голубая рамка
  медленно «дышит» (2.6с); модель разбирается с упавшим шагом — медленное красное
  мигание (2.2с) и снова голубое после успешного фикса; ждёт ответа пользователя —
  частое жёлтое (0.9с); свалился окончательно — частое красное (0.7с); успех
  (разработка закончена, ждёт пересборки прода) — статичная зелёная рамка.
  `cancelled`/`skipped` подсветки не дают. При `prefers-reduced-motion` рамка
  остаётся, анимация выключается.

То же отображаемое состояние видно в списке чатов и в шапке открытого чата
задачи — работу обсуждают в чате, и узнавать «модель ждёт ответа» через открытие
доски незачем. Класс считает та же `ciCardPulse`, кейфреймы в `app.css`
переиспользуются, поэтому цвета совпадают: `.convo--ci-*` на строке списка и
`.taskchat--ci-*` на шапке. Отличие одно: **мигает только активный ран**
(`running`/`fixing`/`awaiting`), у терминального рамка статичная (`failed` —
красная, `done` — зелёная) — постоянное мигание по давно упавшему рану в списке
чатов было бы шумом. Принадлежность чата к задаче видна всегда, независимо от
ранов: accent-полоска слева (`.convo--task`) плюс строка `.ctask` с иконкой типа,
ключом `PRJ-42` и лозенгой основного результата. Если `latestAttempt` сообщает
об отменённом повторе, Sidebar и шапка дополнительно показывают «Последняя попытка
отменена», не заменяя успешную лозенгу.

Данные для этого: `GET /api/conversations/task-chats` (`db.taskChatBadges(userId)`,
канал `conversations:taskChats`) — по одной `TaskChatBadge` на чат с `task_id`:
ключ, тип, семантика текущей колонки и выбранная сервером сводка
(`db.latestCiRunSummary`). Семантика нужна сайдбару без открытой доски: ручной
перенос должен сразу убрать нерелевантный терминальный результат. Запрос уходит
вдогонку списку бесед (`loadTaskChatBadges`), ответ кладётся в `taskChatBadges`
по id беседы, а сводки — в общий `ciSummaries` по `taskId`, **только если основной
ран другой или про задачу ещё ничего не известно**: состояние известного рана ведут
живые кадры `ci.*`, а `applyCiDone` при `success → cancelled/skipped` сохраняет
успех основным и добавляет терминальную попытку в `latestAttempt`. Поэтому
медленный REST-ответ не откатывает живое состояние, а после перезагрузки тот же
выбор восстанавливает сервер. Дополнительной подписки не нужно — `ci.*` уже
рассылаются на все соединения пользователя (`session.ts`), а не только
подписчикам доски.

Признак «модель чинит ошибку» — флаг `CiSlotProgress.fixing`: `tryFix` поднимает
его на входе в fix-loop (фаза «Модель исправляет ошибку») и снимает на выходе,
доска получает это через `ci.run` и через `latestCiRunSummaries` после перезагрузки.
Флаг транзитный: обычный `progress()` его не проставляет.

## Отчёт по задаче: расход модели

Когда задача выполнена, у неё видно, во что она обошлась: стоимость, токены с
разбивкой по кэшу, число запросов к модели, **контекст на запрос (средний и
максимальный)**, время рана и суммарное время работы модели, плюс все шаги CI со
статусом, попыткой и длительностью, объём ответов инструментов и три самых
тяжёлых ответа. До этого от рана оставались только длительности, а расход терялся
целиком: `runTurn` в `ci/modelHooks.ts` выбрасывал и `meta` из `onDone`, и хендлер
`onUsage`. Про контекст на запрос и его сжатие — отдельный раздел ниже.

**Один ход CLI = один «запрос к модели».** Расход пишется по каждому выходу
`runTurn` — работа модели (в том числе продолжения одной сессии после вопроса
или одобрения плана), резюме, каждая попытка fix-loop и шаг актуализации базы
знаний: все они идут через него. Строка ложится в `ci_run_usage` с `run_id` и
`step_id` (у fix-loop это упавший шаг — цикл живёт внутри него) и с `kind`
(`model_work` / `summary` / `fix` / `kb_update`). Ход, о котором CLI не сказал
ничего (мгновенная отмена, клиент без usage), строкой не становится, иначе отчёт
считал бы запросы, которых не было. Запись не бросает никогда: расход — метрика,
и ронять ей ран нельзя, как и телеметрии БЗ.

**Стоимость хранится только настоящая.** В `cost_usd` идёт `total_cost_usd` от
CLI, а когда его нет — там `NULL`, и отчёт считает оценку по
`packages/shared/src/pricing.ts` на лету, помечая её «≈» (как `SessionUsage` у
наблюдателей). Хранить оценку нельзя: смена цен переписала бы историю задним
числом. Неизвестная модель (прайса нет) тоже делает итог приблизительным — сумма
заведомо занижена. Внешнего ключа на `ci_run_steps` у таблицы намеренно нет:
шаг бывает синтетическим, а метрика не имеет права уронить ран нарушением FK.

Сама таблица цен держится на этих же строках: прайс opus и fable подобран под
`cost_usd`, которую CLI назвал на реальных ходах, и `scripts/ci-usage-report.mjs`
печатает расхождение оценки с фактом там, где известны обе (см. `shared.md` и
`testing-operations.md`). До 02.08.2026 прайс завышал opus втрое, и заметить это
было неоткуда: у claude в отчёт идёт настоящая цена, оценка достаётся только
codex — а значит, сравнение движков сравнивало факт с кривой оценкой.

`CiRunReport.kbHit` добавляет сохранённое попадание БЗ. Карточка рядом со
стоимостью и токенами показывает «БЗ: выдано N разделов, пригодились M (P% —
модель открыла файлы из них)»; для старого рана, режима `kbContextMode=off` и
рана с нулём выданных разделов строки нет. Доля важнее счётчика: «выдано 5
разделов» само по себе не говорит, пригодился ли хоть один, — поэтому ту же
долю печатает и строка резюме рана (`formatKbUsageSummaryLine`, см.
`features/kb-usage.md`), а не только этот врез.

**Модель хода — та, которой его РЕАЛЬНО запускали.** В `model` идёт `meta.model`
от CLI, а когда он молчит (codex так всегда) — модель стадии, а не модель рана:
после «модели по стадии» это разные вещи, и подстановка модели рана врала бы про
дешёвые стадии.

**Разбивка по стадиям — `CiRunReport.stages`** (`ciUsageStages`): группа на пару
(стадия, модель) с обычными `CiUsageTotals`, порядок — как в `CI_USAGE_KINDS`.
Пара, а не одна стадия: после смены настройки и в повторном ране одна и та же
стадия идёт на разных моделях, и складывать их цену в одну строку нельзя. Отсюда
и видно, чем каждая стадия посчитана и во что обошлась, — по одной сумме за ран
это не читается. Подписи стадий общие с настройками — `CI_USAGE_KIND_LABELS`.

**Агрегаты — чистые функции shared** (`ciUsageTotals`, `ciUsageStages`,
`sumCiUsageTotals`, `ciTaskTotals` в `ci.ts`), поэтому сервер и UI складывают
одинаково, а тесты идут на числах без моков. Контракт — `CiRunReport` (сводка
рана, агрегаты, стадии и все шаги, у шагов с ходами модели — их расход) и
`CiTaskReport` (все раны задачи + итог: повторы и отмены тоже расход).

REST — `GET /api/ci/runs/:runId/report` и `GET /api/projects/:id/tasks/:taskId/report`
(`db.ciRunReport` / `db.ciTaskReport`), гейт тот же, что у `kb-usage`: чужому
404, а не пустой отчёт. У ранов до фичи строк расхода нет — отчёт открывается,
показывает шаги и время, а деньги и токены рисует прочерками.

UI — `components/ci/CiReport.tsx` в карточке задачи (`TaskModal`), раздел виден
только когда последний ран завершён: пока он идёт, цифры устаревают на глазах, и
смотреть надо ленту. Данные грузит `useRemoteReport` (общий хук врезок-отчётов,
бывший `useKbUsageReport`) через `window.ci.getTaskReport`. По умолчанию открыт
свежий ран со своими шагами; при нескольких ранах переключатель добавляет «Итог
по задаче» с таблицей ранов. Над шагами — таблица «Стадии рана» (стадия, модель,
запросов, время модели, расход); у рана без строк расхода её нет вовсе. Числа форматирует `ci/ciFormat.ts` (нулевое «время работы модели» плитка рисует прочерком: ноль
означает «CLI не сообщил длительность ни по одному ходу», а не «модель работала
0 мс»): `fmtDuration`,
`fmtTokens` (разряды `toLocaleString('ru')` — там неразрывный пробел, DOM-тесты
сравнивают текст только после нормализации) и `fmtUsd`, который сам ставит «≈» у
оценки и пишет «< $0.01» вместо округлённого в ноль «$0.00». Фейк UI
(`test/fakeApi.ts`) отдаёт отчёт из своей же ленты — шаги и длительности есть,
расход пуст (ходов модели фейк не делает), поэтому тестам и сториз есть что
открыть; фикстуры с расходом — `test/fixtures/ci.ts` (`makeRunReport`,
`makeTaskReport`, `makeUsageTotals`, `makeReportStep`).

`runTurn` теперь возвращает `TurnResult` с `meta` (итог из `onDone`) и последним
`onUsage`: счётчики токенов кумулятивны, и у прерванного хода последний `onUsage`
— всё, что о его расходе известно.

**Чего CLI не сообщает — измеряет сервер.** `codex exec --json` не отдаёт ни
`total_cost_usd`, ни длительности, ни `num_turns`, а модель у него бывает пустой
штатно (берётся из его `config.toml`). Поэтому `recordUsage`: длительность — по
замеру хода (`TurnResult.elapsedMs`, часы из `deps.now`), `num_turns` — по числу
событий `onUsage` (одно событие = один ответ модели), модель — `meta.model` →
модель рана → `unknown`. Прайса у `unknown` нет намеренно (`estimateCostUsd`
возвращает `undefined`): итог помечается `costUnderstated` и в UI читается как
«оценка по прайсу, итог занижен», а не как ноль. Замер сервера включает накладные
расходы транспорта и потому НЕ подменяет `meta.durationMs`, а лишь закрывает его
отсутствие.

**Одна семантика входных токенов.** `input_tokens` у claude — вход БЕЗ кэша, у
codex — вместе с прочитанным кэшем; складывать их нельзя, иначе «до/после»
сравнивает разные величины, а оценка по прайсу считает кэш по полной цене входа
(для рана codex это завышало оценку в ~5 раз). `recordUsage` приводит вход к «без
кэша» на записи (у codex вычитает `cache_read_tokens`, с зажимом в ноль) и
помечает строку `input_semantics = 'no_cache'`. Историю задним числом не правим:
у старых строк колонка пустая, и `mapCiRunUsage` считает их `with_cache` для
codex и `no_cache` для claude, а `ciUsageTotals` приводит их на чтении
(`ciUsageInputTokens`) и поднимает `inputNormalized` — в UI это «вход приведён к
„без кэша“».

**Вызовы инструментов за ран** — `ci_run_tool_calls` (`run_id` + вид +
счётчик, UPSERT-инкремент) и `CiRunReport.toolCalls`. Виды —
`bash`/`read`/`grep`/`edit`/`kb`/`other` (`classifyCiToolCall` в `ci.ts`): имя
приходит от CLI в трёх видах (`mcp__remote__read` у claude, `remote:read` у codex,
`Read` у встроенного), а вид должен получаться один, иначе движки несравнимы.
Считается там, где мимо сервера проходит каждый вызов любого движка, — в
`onActivity` хода (`ClaudeLogEntry.tool` — сырое имя рядом с человеческим
`summary`); MCP-эндпоинт для этого не годится: он знает машину и папку, но не ран.
Ход без вызовов строки не пишет: «нет строки» должно означать «счётчика у рана
нет» (ран до фичи), а не «модель ничего не вызвала» — поэтому у старых ранов в
отчёте строки «Инструменты» нет, а не «0». Обе метрики не бросают: любая беда —
пропуск строки, а не упавший ран.

Седьмой вид — `denied`, и это **исход вызова, а не инструмент**: отказ CLI по
неодобренному разрешению («Claude requested permissions … you haven't granted it
yet») либо отказ remote-моста (текст начинается с «Отклонено:»). Раньше отказы
были видны только в сырой ленте — в CHAT-70 их было шесть, и никто их не считал.
Узнаются по тексту результата (`isCiToolDenial` в `ci.ts`): в `tool_result`
имени инструмента уже нет, поэтому в `onActivity` отказ считается отдельной
веткой. В «всего вызовов» (`ciToolCallsTotal`, список `CI_TOOL_CALL_KINDS`)
отказ не входит — сам вызов уже посчитан своим видом, иначе он считался бы
дважды; в отчёте это приписка «· отказов N», которой нет, когда отказов нет. Ход
из одних отказов счётчик всё-таки пишет (`ciToolCallsAny`) — иначе отказы снова
некому показать. Маркеры узкие намеренно: упавший `npm test` и `ENOENT` — не
отказ, и недосчитать честнее, чем записать в отказы ошибку команды.

## Контекст хода: второй множитель цены и его сжатие

Цена хода — это **размер контекста, умноженный на число запросов к API**, и до
CHAT-73 не измерялся ни один множитель. Разбор CHAT-70 по фактическим ценам:
чтение кэша $12.05 из $16.13 за ход модели (75%), 24.1M токенов чтения на ~190
запросов — около 125–130k контекста в среднем на запрос. Каждый вызов инструмента
идёт новым запросом ко ВСЕМУ накопленному контексту, поэтому один толстый ответ
оплачивается столько раз, сколько запросов осталось до конца хода. Измеренный
состав контекста того же рана (скриптом замера, см. `testing-operations.md`):

| часть контекста хода | измерено (ран CHAT-70, `e14f3868`) |
|---|---|
| директива задачи (`taskPrompt` + инструкции моста) | ~4k символов |
| инъекция БЗ (`kb_usage_queries.injected`) | 23k символов (8 обращений, 31 раздел) |
| системный промпт CLI + схемы инструментов + директива | ≤34k токенов (по самому скромному ходу рана) |
| **ответы инструментов** | **~786k символов**: bash 497k · read 184k · grep 58k · edit 24k · БЗ 21k |
| самый тяжёлый ответ | один `bash` на 425k символов (≈106k токенов) |
| выход модели (накапливается и перечитывается) | 92k токенов за ход работы модели |

Считать надо не байты, а «байты × число оставшихся запросов»: тот самый ответ на
425k пришёл 155-м из 187, поэтому его обрезка снимает меньше, чем кажется. По
симуляции на ленте CHAT-68/70 (каждый ответ перечитывается на всех последующих
запросах) лимиты дают **−15…17% среднего контекста на запрос**, а не −25%: ответы
инструментов — это 55–56% чтения кэша, остальное — базовый промпт, перечитываемый
на КАЖДОМ запросе, и накопленный выход самой модели. Отсюда следующий рычаг: не
объём ответов, а число запросов и размер базового промпта (системный промпт CLI со
схемами инструментов — десятки тысяч токенов на каждом запросе). Поэтому лимиты и
сделаны настройкой: их подкручивают по измеренному отчёту, а не по вере. Решение по
зазору до −25% (02.08.2026): дефолты оставлены тесными и с перекосом в хвост, потому
что срезанный токен экономится на ВСЕХ оставшихся запросах, а один лишний вызов из-за
тесного лимита стоит один контекст — обрезка на 10k окупает до семи повторных вызовов.
Проверять на живом ране, а не подкручивать вслепую. Второй множитель — базовый промпт
CLI и число запросов — измеряется в CHAT-78: `ci-usage-report --context` показывает
токеновую оценку директивы и БЗ, верхнюю оценку всего базового промпта и разницу
между минимальным и средним живым контекстом (накопленный хвост). Дублирующая
директива remote-инструментов из `taskPrompt` удалена: правила остаются в системном
хинте CLI; тот же хинт просит объединять независимые чтения и поиски.

**Что измеряется.** `CiUsageTotals` считает `apiRequests` (сумма `num_turns` —
запросы к API, а не ходы CLI) и `maxContextPerRequest`, средний даёт
`ciAvgContextPerRequest` (вход + чтение кэша + запись кэша, делённые на запросы;
выход не входит — он не перечитывается). Ноль запросов — это `null`, а не нуль: у
codex CLI числа не сообщает, и «контекста не было» здесь читалось бы как ложь.
Объём ответов инструментов лежит рядом с их числом — колонка `chars` в
`ci_run_tool_calls` (`CiToolChars`, `ciRunToolChars`), а «кто именно раздул
контекст» — в `ci_run_tool_responses`: вид, подпись вызова, символы и, если ответ
обрезали, исходный объём. Хранится верхушка по объёму (`CI_TOOL_RESPONSES_KEEP`,
лишние удаляются на записи) — это метрика, а лента вызовов и так в `ci_run_logs`.
Объём считается в `onActivity`: в `tool_result` имени инструмента нет, поэтому
ответ сшивается со своим вызовом по `tool_use_id` (`ClaudeLogEntry.toolUseId`,
claude), а без него — по порядку (codex). В отчёте это плитка «Контекст на запрос»
(средний, максимум, число запросов), приписка «ответами N символов» к строке
инструментов и строка «Самые тяжёлые ответы» с тремя виновниками
(`CI_TOOL_RESPONSES_SHOWN`).

**Что режется.** Лимиты ответов моста — в `machines.md`; здесь важно, что они
настройки `ci_settings`, а не константы, и что тем же лимитом режется вывод
команд справочника внутри хода модели. Авто-инъекция БЗ в CI-ране имеет отдельный стабильный
бюджет 1600 символов (обычный чат сохраняет общий бюджет 3500): это навигация,
а полный раздел модель берёт точечно через `kb:document`. Обрезка не ломает fix-loop: тесты гоняет шаг воркфлоу, а его хвост
лога приходит модели отдельным путём (`ctx.logTail`, 20k для шагов-гейтов), плюс
сама обрезка оставляет хвост, а не голову. Директивы remote остаются в промпте,
но описания MCP-инструментов и системный хинт сокращены до операционных правил:
команды через bash, файлы через read/grep/edit, запрет cat/heredoc и явный
`timeout_ms`. Это сохраняет стабильность промпта между запросами и не меняет
ключ кэша внутри хода. Отчёт рана и `ci-usage-report.mjs` показывают среднее
число API-запросов на вызов инструмента; метрика нужна, чтобы проверять пользу
батчинга, а не путать ходы CLI с обращениями к API.

## Замер расхода: методика и вердикт по CHAT-54/55/56

Замер от 02.08.2026 по прод-БД (`ci_run_usage`, `ci_run_logs`, `kb_usage_*`),
повторяется командой `node scripts/ci-usage-report.mjs --since <дата>` (в
контейнере: `--db /data/voicechat.db`). Скрипт даёт на ран: стоимость (настоящую
от CLI либо оценку «≈», у модели без прайса — «занижено»), токены в единой
семантике, время рана и работы модели, попытки fix-loop, вызовы инструментов (из
`ci_run_tool_calls`, а у старых ранов — восстановленные из ленты, тогда «~») и
отдельно то, что было главной гипотезой CHAT-54: сколько раз файл читали
командой внутри `bash` и сколько правок шло heredoc'ом.

Числа (полная таблица — в журнале `docs/kb/log/2026-08-02-*-ci-usage-measurement.md`):

| Ран | Движок | $ | Запросов | Кэш-чтение | bash | read/grep/edit | Чтений файлов в bash | Правок heredoc |
|---|---|---|---|---|---|---|---|---|
| Список чатов | claude/opus | $7.17 | 3 | 7.7M | 75 | 2/0/0 | 49 | 8 |
| Каркас исполнителя | claude/opus | $19.34 | 5 | 17.7M | 112 | 2/0/0 | 89 | 16 |
| RemoteLlmClient | claude/opus | $8.01 | 3 | 4.5M | 41 | 1/0/0 | 30 | 12 |
| RemoteLlmClient (тот же таск) | codex/gpt-5.4 | ≈$1.90 | 5 | 6.4M | 26 | 0/0/0 | 13 | 0 |
| MCP-адресация | codex/gpt-5.4 | ≈$1.88 | 5 | 6.5M | 16 | 0/0/0 | 5 | 1 |
| Реестр исполнителей | codex/gpt-5.4 | ≈$1.73 | 3 | 7.0M | 88 | 0/0/0 | 55 | 15 |

**CHAT-54 (remote `read`/`grep`/`edit`) — эффекта нет, потому что инструментов у
модели фактически не было.** Ни в одном ране файловые инструменты не вызваны ни
разу; файлы читались `cat`/`sed` внутри `bash` (5–89 раз за ран) и правились
heredoc'ом (0–16 раз) — как до фичи. Причина не в модели: у claude
`--allowedTools` содержал только `mcp__remote__bash`, и каждый вызов `read`
упирался в неодобренное разрешение (в ране 02.08 — 6 отказов и 54 чтения через
`bash`), а промпт codex про файловые инструменты вообще не говорил. Оба места
исправлены здесь же (см. `llm.md`), так что проверяемым это утверждение станет на
следующих ранах — сама метрика для этого уже есть.

**Первый ран с реально доступными инструментами (CHAT-70) — половина эффекта.**
Правки переехали полностью (`edit` 55 против одной правки heredoc'ом), чтения —
нет: `read` 41 раз против 61 чтения файла командой `cat`/`sed` внутри `bash`.
Директива просила, но ничего не запрещала, а комбинировать поиск с чтением одной
командой модели удобнее. Отсюда гейт чтения в `bash` (`mcp/bashFileRead.ts`,
границы — в `machines.md`) и счётчик отказов: в том же ране их было шесть, и
видел их только тот, кто читал сырую ленту.

**CHAT-55 (компактный запрос авто-инъекции) — работает численно.** До него запрос
авто-контекста упирался в кап 1200 символов в 6 обращениях из 8 (весь текст
задачи с обрезкой), после — 533–1055 символов там, где в задаче есть бэктики
(1200 остаётся при их отсутствии — это заложенный фолбэк). Выданный объём при
этом не просел: 5 разделов и ~2.4–2.6k символов в обоих случаях, уверенность
`high`. То есть запрос стал вдвое короче при том же результате — но на цену рана
это не влияет: 2.5k символов инъекции против 7.7M токенов кэш-чтения.

**Постскриптум к CHAT-55: короткий запрос оказался и причиной молчания.** Та же
телеметрия на 12 ранах показала, что из выборки выпадали не случайные раны:
авто-инъекция вернула `empty` ровно там, где описание задачи состоит из кода,
путей и идентификаторов (CHAT-54, CHAT-68, CHAT-70), и `delivered` с
уверенностью `high` — во всех девяти «прозаических». Причина — сам приём
CHAT-55: при наличии бэктиков от описания оставалось ТОЛЬКО их содержимое, тема
задачи пропадала, и BM25 искать было нечему. Модель добирала руками (в CHAT-70 —
4 вызова `kb search` и 2 `kb document`, 25k символов), то есть отказ инъекции
стоил денег дважды. Разбор запроса на прозу и код (`kb/taskQuery.ts`) и кодовая
дорожка-фолбэк описаны в `features/kb-usage.md`; численный ориентир прежний —
~2.4k символов инъекции, и он остаётся ориентиром, а не потолком.

**CHAT-56 (полный текст верхних разделов) — не проверено, данных нет.** Код на
месте (`buildKbAutoContext`: первые два раздела целиком, остальные — навигация к
`kb:document`), но после его деплоя в БД ровно один ран (этот), и у него
авто-инъекция вернула `empty` (`no-match`) — сравнивать нечего. Зафиксирован
эталон «до»: 5 разделов по 408–537 символов, всего ~2.4k. Замечание на будущее:
директива БЗ обещает модели «блок контекста ниже» и в случае `no-match`, когда
блока нет.

**Что не удалось развести.** Движок сменился одновременно с оптимизациями
(claude/opus → codex/gpt-5.4), поэтому разница $8.85 → ≈$2.22 за ран — это эффект
СМЕНЫ ДВИЖКА и его прайса, а не оптимизаций: на одном и том же таске
(«RemoteLlmClient») claude дал $8.01 (настоящая цена CLI), codex — ≈$1.90
(оценка), при сопоставимых кэш-чтении (4.5M против 6.4M) и вызовах инструментов.
Ни одного рана с реально доступными файловыми инструментами в выборке нет вовсе,
а телеметрия БЗ существует с 31.07, поэтому по CHAT-56 сравнение осталось
качественным. Отчёта в самой ленте рана нет (там лог и
консоль), но мост `window.ci.getRunReport` для одного рана уже существует.

## Замер: opus против sonnet на шаге актуализации базы знаний (CHAT-75)

Замер 02.08.2026, один и тот же вход: диф CHAT-75 к `main` (15 файлов, 569
добавленных строк) и ровно тот промпт, который строит `kbUpdatePrompt`
(61 482 символа). Две одинаковые рабочие копии, `docs/kb` в обеих откачен к
`main`; ход — `claude -p --permission-mode acceptEdits --output-format json` из
контейнера-исполнителя, цена и длительность взяты из его `total_cost_usd` и
`duration_ms`, а не оценены по прайсу.

| | opus | sonnet |
|---|---|---|
| Цена (от CLI) | $3.60 | **$2.58** (−28%) |
| Время | 6м19с | **5м42с** (−10%) |
| Ходов CLI (`num_turns`) | 61 | 52 |
| Чтение кэша / запись | 4.64M / 64k | 5.18M / 107k |
| Выход | 24.2k | 23.8k |
| Файловых тем задето | 5 + индекс `README.md` | 1 |
| `npm run kb:index` | выполнен | **не выполнен**, индекс остался устаревшим |
| Статья раздела проекта | 1 (3.8k символов) | 1 (3.6k символов) |
| Выдуманные факты | не найдено | 1: хук `postSummary` (на деле `modelSummary`) |

Цифра «$3.60 за шаг» — не артефакт стенда: та же разбивка по прод-БД
(`ci-usage-report.mjs --since 2026-08-02`) даёт на ранах того дня «актуализация
базы знаний на opus: $2.27 (10%), 6м» и «$3.18 (18%), 6м» при работе модели
$14–15, то есть замер попал в тот же порядок, что и живые раны.

**Экономия есть, но она в разы меньше разницы в прайсе.** Цена шага держится не
на выходе, а на чтении кэша: у sonnet тариф втрое ниже, но прочитал он БОЛЬШЕ
(5.18M против 4.64M), и вместо ожидаемых ×3 вышло ×1.4 — минус доллар с рана.
Проверка идентификаторов в правках по коду репозитория: у opus все 46 упомянутых
символов существуют, у sonnet — 39 из 40.

**Разница в охвате важнее разницы в цене.** Opus разнёс факты по темам, которых
изменение касается (`ci-runner`, `shared`, `ui`, `protocol`, `llm`), и
перегенерировал индекс; sonnet написал одну тему и индекс не тронул — то есть
шаг закрылся успехом, а `docs/kb/README.md` уехал в коммит устаревшим. Обе
модели вернули корректный JSON статьи раздела проекта сопоставимого объёма и обе
поставили свежесть (`kb.mjs touch`) и запись журнала.

**Вывод.** Дефолт `kb_update = sonnet` оставлен: доллар и полминуты с каждого
рана при статье того же качества — размен разумный, а узкий охват лечится
промптом дешевле, чем моделью. Но экономия здесь ×1.4, а не ×3, и на ране, где
изменение задевает много подсистем, есть смысл вернуть стадии модель рана
настройкой — она для того и глобальная. Резюме (`summary = haiku`) отдельно не
мерялось: там $0.11 на ран и пересказ готового списка шагов.

## Контракт и UI

Лента рана фильтрует шаги (все, упавшие/timeout/interrupted, команды, ходы
модели), ищет по логу без учёта регистра, переходит между совпадениями и умеет
сворачивать/разворачивать все шаги. `CiLogLine` — транспортный chunk, а не
физическая строка: `logRows` в `packages/ui/src/components/ci/ciFormat.ts`
сначала склеивает chunks шага и снимает ANSI, и только затем делит текст для
нумерации и поиска. Построчные ссылки имеют вид `#step-<id>-L<n>` и раскрывают
свёрнутых родителей. Номер строки начинает диапазон, Shift выбирает его конец;
копирование не включает ANSI. У каждого шага своё слежение за концом и
ограниченная область прокрутки. Browser artifacts сохраняют authenticated loader.

Ожидающий вопрос показывает длительность ожидания. «Ответить позже» сохраняет
частичный ответ в sessionStorage по идентификаторам рана и interaction и скрывает
форму, не отвечая серверу; повторное открытие восстанавливает черновик. Одобрение
плана показывает prefix/suffix diff с предыдущей plan interaction. Вопросы
приходят отдельными realtime-событиями: и `TaskRunFeed`, и `DevelopmentRunFeed`
в `packages/ui/src/components/ci/TaskRunFeed.tsx` обязаны подписываться на
`onInteraction`, заменять interaction с тем же id в своём cache и снимать
подписку при unmount.

Run details and snapshots include an optional project queue summary: visible
waiting/busy task identities, project-local ordering, and server-wide occupied
slot count and limit. Queue ordering follows the board order used by the
scheduler. Removing a queued run uses dequeue and reports a race with start;
confirmed bypass uses the existing parallel start, promoting the queued run.
An active feed refreshes its queue snapshot every five seconds.

The feed loads getRunReport and refreshes active usage every 15 seconds. Its
token bar and report table use the existing stage/model aggregates and retain
estimated/unknown-cost semantics. The console uses the shared Dialog, command
history, read-only path completion and confirmation for destructive shell
commands. Mobile layouts use step cards, bounded logs, sticky bottom actions
and a full-screen console.

Task command settings receive commandContext (machine, command workdir and
environment) from the server. Slot previews expand known environment references
for display; execution keeps shell evaluation and passes the environment as
quoted arguments. An explicit confirmed machine check uses the existing fs.exec
bridge, is aborted after at most 30 seconds and displays the first 50 output
lines. Built-in steps and PROD_DIR-routed commands are identified separately and
are not executed by this local check. The cleanup warning remains.

`retry-from-step` принимает необязательный `stepId` корневого model-work или
каталожного command-шагa. Перед отправкой лента показывает, какие шаги останутся
в истории и какие выполнятся снова. Это продолжение того же `runId` в той же
рабочей директории; точка возобновления строится по текущей конфигурации слотов,
а не по сохранённой копии старого workflow (см. `retryFromFailed` в
`apps/server/src/ci/runManager.ts`). Если command id удалён из слота или встречается
там несколько раз, точку нельзя определить однозначно и сервер требует полный
повтор вместо молчаливого выбора другого вхождения.


Типы — `packages/shared/src/ci.ts`; REST-пути и WS-сообщения `ci.*` — в
`protocol.ts` (union'ы + `*_MESSAGE_TYPES`). Роуты — `routes/ci.ts`. Мост
`window.ci` (`remote/ciBridge.ts`), стор `ci*` + подписки. UI (`components/ci/`):
`CiCommands` (виджет-справочник + глобальные настройки + предложения + отчёт по
месту), `RunFeed` (лента рана + консоль), `CiReport` (отчёт по расходу в карточке
задачи), `CiTaskSettings`/`CiSlotEditor` (настройки
задачи), `CiProjectDefaults`, `CiConsole` (US-6, read-only/edit). Стиль — токены
`var(--…)` в `app.css`, без хардкода.

Счётчик `N/M` в шапке `RunFeed` дополнен кнопкой «Показать шаги рана».
Доступный popover строит нумерованный список из фактических корневых
`CiRunDetail.steps`, отсортированных по `position`: вложенные
`model_command` не входят в прогресс слотов и потому остаются только внутри
`model_work`. Каждый пункт показывает текстовую подпись статуса и отдельный
знак; активный шаг имеет `aria-current="step"` и визуальный маркер. Popover
открывается наведением, фокусом или нажатием, закрывается с небольшой задержкой,
повторным нажатием, Esc и нажатием снаружи. Он рендерится порталом,
переставляется выше/ниже кнопки по свободному месту, ограничивается viewport и
вертикально прокручивается; длинные названия переносятся.

Контракт каталога машины задачи — `CiTaskMachines` в
`packages/shared/src/ci.ts`, REST — `GET …/tasks/:taskId/ci/machines` в
`apps/server/src/routes/ci.ts`. Он содержит все собственные машины и только явно
предоставленные этому проекту чужие машины, без дублей. Для варианта возвращаются
owner/ownership, online, sharedWithProject, isMyDefault, canUse,
unavailableReason и load; путь чужой машины не раскрывается.

Запуск задачи разрешает машину единообразно: явный `agentId` запуска →
явный `Task.agentId` → текущий `Project.defaultAgentId`. Значение `null` у
задачи остаётся наследованием и не заполняется после запуска, поэтому смена
project default действует на следующий ран существующей задачи. Персональный
default инициатора и load-aware fallback в цепочку задач не входят. Перед
фактическим стартом queued-рана `execute` повторяет членство, предоставление,
существование и online-статус; автоматического переноса нет. В `ci_runs`
фиксируются `agent_id`, исторический owner id/name и источник `explicit`,
`task_pinned` или `project_default`; legacy-источники остаются читаемыми.

Корректный структурированный `taskLaunch` из чата проекта сразу открывает в
`App.tsx` стандартную карточку задачи (`TaskModal`) в режиме несохранённого
черновика. В ней доступны обычные поля карточки, а также движок и модель;
начальная пара берётся из пользовательских Settings, список моделей зависит от
выбранного движка. «Работать в текущем чате» закрывает карточку без создания
задачи, а выбор отправляется модели отдельным следующим ходом. «Создать в
InProgress» передаёт выбранные движок и модель как разовый override в `POST
.../ci/run`: они фиксируются в новом ране, но не меняют конфигурацию CI задачи
или проекта.

## Временная шкала задачи

Карточка задачи содержит отдельную вкладку «Временная шкала». Её единственный
источник — версионированный ответ `GET
/api/projects/:id/tasks/:taskId/timeline`: типы находятся в
`packages/shared/src/timeline.ts`, агрегация — в
`VoiceChatDb.taskTimeline`, отображение — в
`packages/ui/src/components/kanban/TaskTimeline.tsx`. Абсолютные отметки сервер
отдаёт как UTC ISO 8601, а UI форматирует их в локальном часовом поясе. Числовые
длительности уже рассчитаны сервером; UI добавляет текущее время только к
незакрытому активному интервалу и к возрасту незавершённой задачи, ничего не
сохраняя и не перечитывая шкалу.

Агрегатор читает фактические `tasks.created_at/updated_at/done_at`, development
`ci_runs` и `ci_run_steps`, `ci_interactions`, task preparation,
специализированные Component QA / integration-test / QA-stage раны,
QA preparation, ручные `qa_sessions` и merge-раны. Статусы приводятся к
`queued|running|awaiting_input|succeeded|failed|cancelled|skipped`; исходные id
и kind сохраняются в связях с ранами. Фактически подтверждённая модель берётся
из `ci_run_usage.model`; снимок запрошенной модели не выдаётся за использованную.
Машина берётся из сохранённого `agent_id` и справочника agents.

Каждая исходная запись становится неизменяемой попыткой со стабильной связью на
ран, затем попытки группируются в этапы по нормализованному типу. Внутри этапа
они упорядочены по номеру попытки и id; сами этапы — по позиции workflow, затем
по фактическому времени и стабильному id. Поэтому повторные и параллельные раны
не перезаписывают историю и сохраняют детерминированный порядок.

Очередь известна только при наличии обеих границ `created_at` и `started_at`.
Awaiting-input строится из `ci_interactions.created_at/answered_at` и вычитается
из активного интервала CI. Для старых preparation-записей без `started_at`
активное время остаётся `null`, даже когда можно вычислить календарный интервал.
Незакрытые интервалы имеют `finishedAt: null` и `durationMs: null`.
Суммы задачи для active, queue и awaiting_input считаются как длина объединения
пересекающихся интервалов каждой категории отдельно, поэтому параллельные раны
не удваивают время. Полный цикл завершённой задачи — строго
`tasks.created_at → tasks.done_at`, а последнее изменение — максимум только
фактических отметок задачи, ранов и интеракций; `generatedAt` и живой тик в него
не входят.

Нативные `details/summary` сохраняют клавиатурное управление и
`expanded/collapsed`. Таймер меняет состояние времени внутри уже смонтированных
строк раз в секунду: запрос выполняется один раз при открытии вкладки, поэтому
раскрытие, прокрутка и фокус не сбрасываются. Отсутствующие исторические поля UI
показывает как «Нет данных».

## Проверка

`apps/server/src/ci/*.test.ts` (включая `kbUpdate.test.ts`: статьи шага базы
знаний пишутся с `scope='project'` и id проекта задачи, пустой диф даёт «нечего
обновлять», неразборчивый ответ и исключение хука дают `skipped`-шаг при успешном
ране, таймаут хука не вешает шаг, пробел из блока `kb-gaps` доезжает до промпта
шага целым пайплайном; `modelHooks.test.ts` — валидация всех проектных
документов до записи: невалидный второй документ не даёт вызвать
`saveKbDocument` ни разу, а путь поля уходит только в технический лог;
`kb/codeUpdate.test.ts` — разбор дифа, выбор задетых статей по `areas`, разбор
ответа модели (чистый JSON, отчёт вокруг единственного json-fence, fence без
метки, несколько кандидатов, битый JSON, каждое обязательное поле документа
таблицей `it.each`), блок пробелов в промпте (с найденным ответом и без него,
пустой диф с пробелами); `shared/src/kbGaps.test.ts` —
разбор блока и капы; `db/database.kbUsage.test.ts` — пробелы рана из телеметрии
(отвеченный вопрос не пробел) и дедуп названных моделью; `cancel.test.ts`: отмена в фазе модели с
разблокировкой очереди проекта, сторожевой таймаут на глухом к `signal`
исполнителе, отмена рана из очереди и в слоте команд, повторный «В очередь»
сразу после отмены (задача не считается занятой) и мгновенное закрытие
отменённого рана из очереди, изолированный
`npm_config_cache`, инфраструктурная ошибка мимо fix-loop; `infraErrors.test.ts` —
классификатор; `testGate.test.ts`: запрет самопроверки в промпте, тестовая
команда мимо списка инструментов модели (а `npm ci` в нём), зелёный со второй
попытки → слот «после» доходит до прод-контейнера, десять попыток впустую →
`failed` с диагнозами, инфра-сбой мимо цикла, `--resume` в fix-loop и длинный
хвост лога; `apps/llm-runner/src/cli/childKill.test.ts` — SIGTERM→SIGKILL; `apps/agent/src/execKill.test.ts` —
снятие дерева процессов; `interactions.test.ts`: пауза на вопрос,
409 на повторный ответ, бюджет уточнений, гейт плана approved/rework/отмена,
разовый оверрайд режима; там же пустой ход модели: вызовы инструментов есть, а в
копии нет ни коммитов, ни изменений → ран `failed`, слот «после» не запускался,
рабочая копия не освобождена, карточка в рабочей колонке, в резюме чата «Работа
не сдана»; и обратный случай — без вызовов инструментов пустая копия ран не валит;
в `runManager.test.ts` — резюме в чате: сообщение с меткой
`ciRunSummary`, кадр `chat.message` по WS и резюме при упавшем слоте «после»;
там же база знаний в ране: обращения с `ci_run_id`, строка БЗ в резюме, режим
`off`, сломанная база не меняет статус рана, 200/404 у отчётов; `report.test.ts` —
расход по ходам в `ci_run_usage`, суммы и шаги в `GET .../report`, оценка «≈» без
`total_cost_usd`, ран без строк расхода и 404 чужому, разбивка по стадиям с
моделями; `modelHooks.test.ts` — форма запроса по режимам, снятие токена БЗ при
отмене, модель по стадии: дефолт (разработка на модели рана, резюме и БЗ
дешевле), переопределение настройкой, чужая для движка модель мимо стадии и
откат пустого хода на модель рана с памятью до конца хука, а также пробелы БЗ:
молчание базы уезжает в промпт шага вопросом, названный моделью пробел — с
ответом и попадает в статью, fix-loop получает формат блока и пишет свой пробел,
пустой диф с пробелом ход делает, а без пробелов — нет, сломанная запись пробела
ход не роняет) и `db/database.ci.test.ts` (35+ тестов): пустые слоты,
падение слота «до» с откатом, `allow_failure`, `is_cleanup`, конкурентные раны,
fix-loop и исчерпание попыток, вызов команды моделью, консоль read-only. Конечное
состояние карточки покрыто для всех четырёх исходов (успех + мерж → «Готово»,
успех без мержа → «Ожидает мержа», падение и отмена → `prev_column_id`, нет
колонки — не двигаем) плюс «упало → починили → новый ран доводит до «Готово»»,
повтор с упавшего шага и самовосстановление грязной рабочей копии без ручного
отката. UI —
`components/ci/*.dom.test.tsx`, состояния карточки, включая «после смены статуса не остаётся ни лозенга, ни
фазы, ни пульсации прошлого рана», — `kanban/TaskCard.dom.test.tsx`
(+ сториз `CiRunning`/`CiFixing`/`CiAwaitingInput`/`CiFailed`/`CiSuccess`) и
`TaskModal.dom.test.tsx`; хелперы — `shared/src/ci.test.ts`. Вкладку подготовки
покрывают `TaskModal.dom.test.tsx` (невидимость без истории, автовыбор вкладки
активным раном, таблица статусов `running|success|failed|cancelled` с допустимыми
действиями и отсутствием development-кнопок, пустое состояние, retry добавляет
вторую строку истории), `KanbanBoard.dom.test.tsx` (клик «Лента подготовки»
открывает модалку сразу с `aria-selected` на нужном табе), `TaskCard.dom.test.tsx`
(`onOpen('t1','preparation')`) и `database.projects.test.ts` (повтор даёт
`attempt: 2`, обе записи остаются в истории). Гейт: `npm run -w @voicechat/server typecheck && test`;
UI — `typecheck` + `@voicechat/web build`.

## Группированный fail-fast test pipeline

До этой задачи CI использовал общий `CiRun` с потоковыми шагами, fix-loop и
частичным разбором тестов; отдельной модели полного группированного прогона не
было. Теперь полный `TestRun` отделён от development-run и фиксирует проект,
задачу, feature-ветку, точный commit SHA, workspace/машину, preview, модель
анализа, инициатора, номер попытки и ссылку на предыдущую попытку. Контракты
находятся в `packages/shared/src/ci.ts` (`TestRun`, `TestGroupRun`,
`TestGroupConfig`). Проектный порядок хранится в конфигурации, а
`BASE_TEST_PIPELINE` задаёт поставляемый профиль: typecheck, shared/contract,
server, UI unit/DOM, build, Storybook build/smoke, Playwright smoke и Playwright
regression.

Статусы полного рана и группы определены отдельно в shared-контракте. Группа
проходит `queued → running → passed|failed|cancelled` либо до старта
`queued → skipped|not_applicable`. `createTestPipelineCoordinator` в
`apps/server/src/ci/types.ts` запускает группы по `position` строго по одной
и перед каждым сохранением проверяет этот инвариант. После первого обязательного
падения `blockedGroupsAfterFailure` помечает оставшийся queued-хвост
`skipped/blocked_by_failure`; завершённые и N/A группы не меняются.
Необязательное падение не обрывает цикл, но итоговый run всё равно становится
`failed`. Команда, её версия, SHA, времена, exit code, counters, текущие
suite/test, процент, raw log, распознанные failures и artifacts входят в снимок
группы. Ошибка parser добавляется рядом с исходным логом, а не подменяет
результат команды.

Перед Playwright preview-guard сверяет preview SHA с SHA рана, выполняя
подготовку/health-check в своём адаптере. Ошибка guard классифицируется как
`infrastructure`; product failure хранится отдельно. HTML report, trace,
screenshots/video передаются как `TestArtifact` и связываются с группой.
Ручной Playwright N/A сервер разрешает только ролям owner/tester и требует
причину и альтернативный способ проверки; решение фиксирует пользователя,
время и SHA. Обязательные группы нельзя сделать N/A.

Повторы разделены контрактом coordinator. Точечный повтор выполняется отдельным
`executeTargeted`, записывает аудит с командой, exit code и SHA и не мутирует
статус полного pipeline и не запускает следующие группы. Полный повтор — новый
`TestRun` с новым SHA и `previousRunId`; `sameTestRunRevision` не позволяет
считать результаты разных SHA одним прогоном. Отмена посылает AbortSignal
активному исполнителю, текущую группу закрывает `cancelled`, queued-хвост —
`skipped/cancelled`, сохраняя завершённые результаты.

В `apps/server/src/db/schema.ts` подготовлена персистентная схема grouped pipeline:
`ci_test_group_configs`, `ci_test_runs`, `ci_test_group_runs`,
`ci_test_events`, `ci_test_targeted_runs`. Сам coordinator пока хранит
активные раны в памяти и делегирует сохранение/аудит интерфейсу
`TestPipelineStore`, исполнение — `TestPipelineExecutor`, preview —
`TestPreviewGuard`; конкретные DB, HTTP/WS, UI и runner-адаптеры grouped pipeline
в код не подключены. `subscribe` отдаёт полный снимок при каждом publish, а
потоковый и сохранённый лог проходит инъектируемую redaction-функцию. Чистые
переходы и права покрыты в `packages/shared/src/ci.test.ts`; серверные сценарии
success, fail-fast, preview infrastructure failure, N/A и targeted retry — в
`apps/server/src/ci/infraErrors.test.ts`.

## Межстадийный fix cycle автотестов

Shared-домен в `packages/shared/src/ci.ts` описывает состояние задачи, цикл,
структурированную диагностику и дочерние точечные запуски. Там же находятся
консервативная классификация падения, стабильный fingerprint с нормализацией
динамических частей сообщения, сравнение повторной и новой ошибки, нормализация
лимита и серверная проверка узкой test-команды. Только `product_failure` допускает
автоматическое исправление; infrastructure/configuration/cancelled/unknown не
расходуют попытку. Полный перечень полей и статусов следует читать из shared-
контракта, а не восстанавливать из текста лога.

`createTestFixCycleCoordinator` в `apps/server/src/ci/types.ts` атомарно работает
через инъектируемый `TestFixCycleStore`. Идемпотентный ключ — пара test run и
failed group. Для продуктового падения coordinator проверяет effective limit,
фиксирует снимок выбранной fix-модели и исходный commit SHA, создаёт queued-цикл,
ровно один раз увеличивает `usedAttempts`, переносит карточку в `development` и
пишет аудит. При исчерпанном лимите цикл не создаётся, карточка переносится в
`decision_required`; наличие активного цикла запрещает второй старт.

Персистентная форма подготовлена таблицами `ci_test_fix_task_state`,
`ci_test_fix_cycles`, `ci_test_fix_targeted_runs` и `ci_test_fix_decisions` в
`apps/server/src/db/schema.ts`. Проектный `ciTestFixCycleLimit` имеет дефолт 10,
принимает только целое число не меньше нуля, возвращается в `ProjectSummary` и
меняется владельцем через общий `PATCH /api/projects/:id`; миграция добавляет
колонку существующим проектам. Task override представлен в домене и схеме, но
отдельного API для него пока нет.

Граница текущей реализации принципиальна: таблицы fix-cycle ещё не имеют методов
чтения/записи в `VoiceChatDb`, а coordinator не собран с DB-store и не вызван из
завершения grouped pipeline. Запуск fix-модели, построение её исторического
контекста, выполнение и сохранение точечных проверок, повтор полного pipeline,
восстановление после рестарта, HTTP/WS-события и UI истории/решений пока не
подключены. Поэтому наличие контрактов и схемы само по себе не меняет фактический
runtime-поток карточки.

## Переход в QA-workflow

Успешный development-ран без выполненного legacy-шага мержа переносит карточку в
системную колонку `component_qa` и пишет событие `run.component_qa`. Legacy
`qa_preparation` больше не является визуальной стадией доски: при миграции её
карточки безопасно объединяются с `component_qa`, а сама колонка удаляется.
Следующие `integration_tests`, `automated_qa` и `manual_qa` остаются отдельными
quality gates; допуск из ручной проверки переносит карточку в `awaiting_merge`.
У первых трёх пост-development стадий есть собственные раны и вкладки карточки —
[qa-stage-runs.md](qa-stage-runs.md).
Домен критериев, sessions, результатов и скриншотов описан в
[manual-qa.md](manual-qa.md).

Стадия `component_qa` больше не проходится вручную: она ведёт собственные раны
`component_qa_runs`, привязанные к workspace и SHA завершившегося
development-рана, и сама переводит карточку в `integration_tests` при
выполненном gate. Перед стадиями проекта раннер сам ставит зависимости
(`workspaceInstallCommand` в `ci/workspaceDeps.ts`: `npm ci --no-audit --no-fund`
кэшем задачи из `ci_workspaces.npm_cache_dir`) — checkout достаётся от
development-рана и своих `node_modules` может не иметь. Установка пишется
отдельной записью команд `install` («Установка зависимостей»), нумерация стадий
проекта от этого не меняется. То же самое делает раннер интеграционных тестов
(`ci/integrationTests.ts`).

**Команды стадий настраиваются раздельно.** `projects.component_qa_command` и
`projects.integration_test_command` перекрывают общий `projects.test_command`;
пустое значение наследует его, поэтому старые проекты работают как раньше. До
разделения обе стадии брали `test_command`, и полный гейт монорепо прогонялся по
разу на каждой стадии плюс в merge-ране — на коде, который уже прошёл его в
разработке.

**Зелёный прогон запоминается по коммиту.** `ci_gate_results` хранит пару
«`commit_sha` + подпись набора команд» (`gateSignature` в `shared/qa.ts`) со
ссылкой на ран-источник; уникальный индекс по этой паре. Раннер перед прогоном
зовёт `findPassedGateResult` и, если результат есть, закрывает ран как `passed`
с единственной записью команд `cache`, отметкой источника в логе и **без**
установки зависимостей. Пишется только успех: падение может быть флаки, и повтор
обязан реально выполнить команды. Кэш снимает повтор той же стадии на том же
коммите и переиспользование между стадиями, когда их команды совпадают.

Падение стадии прогоняется через
`classifyCiInfraFailure`: сбой машины и пустая рабочая копия
(`missing_dependencies` — `command not found` вместе с кодом 127) закрывают ран
как `blocked`/`infrastructure` и не уходят в fix-loop как дефект реализации. Возврат на доработку из неё запускает обычный development-ран
через `CiRunManager.start` (карточка уезжает в `development`) и передаёт модели
`fixContext` со `stepId` `component_qa:<runId>`, логом команд и списком упавших
сценариев. Подробности — в [manual-qa.md](manual-qa.md).


## Подготовка и разработка видят файлы Make-макета

Ран подготовки (`launchTaskPreparation` в `server.ts`) и раны разработки
(`modelHooks.ts`) получают `makeSources` из `task_designs` задачи
(`buildTaskMakeSources`): раннер подключает read-only MCP-источник и добавляет
системный хинт. Промпт подготовки дополнительно содержит заметку
`preparationDesignNote` (`ci/preparationNotes.ts`): она называет инструменты
(`mcp__<name>__make_list_files/make_read_file`) и прямо запрещает искать
опубликованную страницу по URL — изнутри рана она не открывается, и модель
блокировала подготовку вопросом «критичный источник истины недоступен»
(случай CHAT-391).

Всё это работает только при существующей связи `task_designs`. Задача из
Make-чата теперь связывается автоматически (см. projects.md, «Задача из
Make-чата связывается с макетом автоматически»); задача, созданная иначе
(доска, канбан-ассистент), связывается вручную из карточки («Дизайн» →
«Связать дизайн») — и это чинит подготовку без пересоздания задачи.

Проверка в тестах — `ci/taskPreparationMake.test.ts`: мок-CLI перехватывает
LlmRequest подготовки, и видно ровно то, что увидела бы модель (makeSources и
заметка в промпте). Реальный ран на локальном стенде не запускается: свежий
CLI-профиль не авторизован («Not logged in»).
