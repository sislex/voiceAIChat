---
updated: 2026-12-25
checked: a7cbda58d
id: llm-runners
title: Исполнители LLM: контейнеры с claude/codex CLI
kind: feature
areas:
  - apps/server/src/llm
  - apps/server/src/config.ts
  - apps/server/src/routes/admin.ts
  - packages/shared/src/llm.ts
  - apps/server/src/claude/types.ts
  - apps/server/src/server.ts
symbols:
  - buildRunner
  - RunManager
  - claudeArgs
  - codexInvocation
  - runnerHealth
  - LlmRunBody
  - LlmRunFrame
  - parseLlmRunFrame
protocols:
  - llm-runner-v1
aliases:
  - исполнитель LLM
  - llm-runner
  - runner-work
  - runner-personal
---

# Исполнители LLM: контейнеры с claude/codex CLI

The Core Claude sink preserves the result's session cost in
`claudeSessionCostUsd` and reports the last call's input separately as
`contextInputTokens` when available. `catalogSize` can pass observed tool
schemas to the attempt recorder. These are Core observations and require no
extra runner request.

## Core observation contracts

`llm/catalogSize.ts` optionally reports complete input/output tool schemas to
the attempt snapshot recorder. Incomplete catalogs do not invoke that observer.
`llm/sinks.ts` preserves Claude's raw result cost as claudeSessionCostUsd before
turn normalization; costUsd remains the known cost of the current turn.
The new Studio limits in config and snapshot hooks in server registration do not
move runner ownership back into Core.

## Make Claude context budget (SISL-10814)

Core `turns.ts` already sends `toolOnly: true` for effective workspace Make
turns. The paired llm-runner change in branch SISL-10814 replaces
`--tools ""` with `--tools ToolSearch` in `claudeArgs`, while retaining strict
MCP configuration and local-tool denials. Per-invocation settings force
`ENABLE_TOOL_SEARCH=true` and disable auto memory; saved profiles are unchanged.
Both runner execution paths share the builder. No Core protocol change or
browser tool removal is required.

The [Claude Code MCP reference](https://code.claude.com/docs/en/mcp#configure-tool-search)
confirms that excluding ToolSearch forces eager loading of MCP descriptions.
Discovery requires a supported model/provider and does not override managed
policy. The runner change must be released separately before this behavior is
available on a deployed stand. No deployment is implied by this Core KB update.

Acceptance still requires an authenticated fresh Make session: sum the first
assistant message's input, cache-creation and cache-read usage (target <= 40,000),
then exercise Make write/check and browser preview inspection. Unit argv checks
do not establish that token budget or live browser behavior.

## Web tools on the runner

Core sends `webMcpUrl` for the Web server. With `nativeWebSearch`, Claude
also gets WebSearch and Codex selects live search, including tool-only
turns. Gemma gets MCP search instead. A configured provider can issue
[Web grants](../llm.md#web-tools-in-chat-turns) independently of the
consumer's tool transit. The upstream request contains `webConversationId`.

## Model API base paths

The optional `LlmRequest.systemPrompt` carries instructions separately from the
user prompt. `RemoteLlmClient` checks `capabilities.systemPrompt` at the same
base-path-preserving health URL before dispatch (five-second discovery timeout).
Missing support or discovery failure appends instructions back to the prompt and
omits the field; cancellation during discovery prevents dispatch. No model run is
retried by this negotiation. For Claude with `textOnly: true` and nonblank
instructions, `systemPromptMode: "replace"` requires the destination to advertise
`capabilities.systemPromptReplace: true`. Without it the client omits the mode.
Codex never receives the field. See [text-only transport](../llm.md#text-only-claude-turns-never-resume).

The public model API defaults to four concurrent operations per token. A busy Codex
thread is reported as an `err` frame containing `model_api_thread_busy`; the
consumer maps it to the localized busy-thread message. Other internal runner
errors are not forwarded as user-facing reason frames.

`RemoteLlmClient.accountingFetch` appends the endpoint to `runnerBase(baseUrl)`.
Health therefore preserves `/api/model-runner` and the bearer token instead of
resolving `/v1/health` against the origin. The stand supplies both provider URLs
and the token from its model API pair; see [stand setup](../deploy.md#стенд-за-3-шага).

## Tool transit recovery

Core accepts wildcard exclusions from the shared context catalog. For tool-only transit the client removes whole-server exclusions for absent History, Make Design, Browser, Console, Make and Kanban servers. This keeps older model APIs from rejecting redundant wildcards.

Older Model API versions reject wildcard disallowedTools with HTTP 400
`invalid_request` before dispatch. Make /lean can disable history and design
sources via leanOmissions, producing `mcp__history__*` and
`mcp__make_design_*__*` in both parallel branches. ToolTransitClient.prepare
omits whole-server masks only for MCP servers absent from the tool-only
declaration. Connected-server exclusions and individual names are preserved.
The original request is unchanged. On the provider, transitRequest accepts
exact masks derived from CONTEXT_MCP_ITEM_IDS via toolNameForContextId in
packages/shared/src/contextGating.ts. Other names still require 1–160 word
characters, dots, colons or hyphens. The limit remains 400 entries. Arbitrary
wildcards are invalid. This validation is independent of model and provider.

`ToolTransitClient` probes its socket every 20 seconds and drops it after two
silent periods. Messages and pong frames refresh liveness; stale socket events
cannot clear a replacement connection. When Core refuses a declared run with
HTTP 409 `tool_transit_unavailable`, `RemoteLlmClient` waits up to eight seconds
for a new transit acknowledgement, declares the tools again and resends once.
Cancellation during that wait prevents the resend. Failure to reconnect is
reported to the caller. This retry applies to a refused run, not to an already
executing model turn or system-prompt capability negotiation.

## Public Core adapter

Core's catalog measurement can pass tool input and output schemas to
the attempt recorder. The Claude sink preserves the raw session cost in
`claudeSessionCostUsd` before Core accounts for the individual turn.

Model health also advertises healthy, tariff-allowed speech kinds in
`capabilities.speechProxy` when the separate speech flag is enabled. Speech
transport uses its own runner credentials and limits; it does not expose LLM
runner operations. See [speech API](../stt-tts.md#speech-api-proxy).

The raw provider adapter is separate from `/run`: when
`VC_MODEL_API_PROVIDER_PROXY=true`, `routes/modelProvider.ts` streams
`provider/anthropic/*` and `provider/openai/*` to `VC_LLM_RUNNER_URL` using
`VC_LLM_RUNNER_TOKEN`. It requires runner `capabilities.providerProxy`, uses a
separate per-token concurrency default of 8, and bills observed JSON/SSE usage
through Core's outbox. It does not expose private runner administration or receipts.
Tool transit liveness is probed every 20 seconds; two silent periods drop the
socket. A pre-dispatch 409 `tool_transit_unavailable` can trigger one retry after
an acknowledgement of the replacement connection (up to eight seconds).

A second Core can use another Core's `/api/model-runner` URL with a user API
token through the existing RemoteLlmClient. The public adapter preserves raw
runner frames while deriving the user and tenant from authentication, performing
Billing admission, and defaulting to tool-free execution. An explicitly enabled
provider transit with a per-token grant can relay the application's declared MCP
endpoints; it grants no access to the provider's own tools. It exposes no runner
filesystem, administration or receipt endpoint. The health response deliberately
does not advertise the private accounting protocol. See
[API models](../llm.md#api-моделей).

## Storage-backed uploads in Core

For a file-only grant, `historyMcpUrl` serves `chat_files_list` and
`chat_files_read`. A grant with output also enables `chat_files_write` and
`chat_image_generate`. The executor must preserve MCP image blocks for the model. The
ordinary Workspace attachment transport still uses `LlmAttachment` and the
authoritative `storage:<spaceId>/<path>` identity. For visual inputs without
transit, `RemoteLlmClient.supportsInputImages` checks the provider list in
health and returns false on probe failure. See [Chat attachments](../llm.md#storage-backed-chat-attachments).

Since llm-runner 0.3.27, tool-free Claude requests accept preserved PNG, JPEG,
GIF and WebP attachments as visual input. The runner's `prepareLlmAttachments`
keeps only attachments with `preserveServerPath: true` and a supported picture
extension. `claudeInvocation` writes their base64 values as `image` blocks,
followed by the prompt's `text` block, in the first user message sent to Claude
with `--input-format stream-json`. The embedded `ClaudeCli` and HTTP
`RunManager` share this invocation path. Runner health advertises both `codex`
and `claude` in `capabilities.inputImages`; unsupported attachments remain text
context rather than visual inputs. The owner implementation and tests are in
`sislex/llm-runner` under `src/cli/attachments.ts`, `src/cli/claudeCli.ts`,
`src/run/rawRun.ts` and `src/server.test.ts`.

## Repository boundary

`sislex/llm-runner` owns CLI spawning, profiles and runner HTTP implementation.
`apps/llm-runner` references below describe that extracted owner, not a Core
workspace. Core owns `llm/remoteClient.ts`, `llm/runnerFsClient.ts`, engine
selection and the Shared request contract. Runner-internal lifecycle details
are retained as migration context; consult `llm-runner:README.md` for owner updates.

`spawn` CLI уезжает из контейнера сервера в отдельный процесс — **исполнитель**
(`apps/llm-runner`). Мотив не в изоляции ради изоляции: под одной установкой
Claude Code нельзя одновременно держать рабочую и личную подписку, а CLI ещё и
делят с сервером лимит памяти, которого не хватает STT-моделям. Полный замысел с
реестром исполнителей и выбором в UI — `docs/plans/llm-runners.md`; здесь описано
то, что уже есть в коде.

## Что сделано и что ещё нет

Воркспейс `apps/llm-runner` поднимает Fastify не только для хода модели, но и для
профильных файловых API. Помимо `/v1/run`, `/v1/run/:id` и `/v1/health` у него
есть `GET /v1/auth/status`, `GET /v1/files/read`, `GET /v1/fs/cc/*`,
`GET /v1/fs/cx/*`, `GET /v1/fs/cc/watch` и `GET /v1/fs/cx/watch`. Туда же
**физически переехали** `claudeCli.ts`, `codexCli.ts`, `childKill.ts`, `mcp.ts`
(`claude mcp list`), `cliProfiles.ts`, наблюдатели CC/Codex и чтение статуса
логина — сервер их больше не содержит как источник истины.

Для самих ходов сервер уже ходит в исполнитель по HTTP через `RemoteLlmClient`, а
для профильных файлов и проводника — через `RunnerFsClient`. There is no embedded CLI fallback. `server.ts` selects an injected client,
a configured `RemoteLlmClient`, or `unconfiguredLlmClient()` for each provider.
Missing runner configuration does not stop unrelated Core modules from booting.

Срез реестра исполнителей уже реализован: SQLite-таблица `llm_engines` хранит
`name/kind/base_url/token/enabled/allowed_roles/is_default`, а админка web UI
умеет список, создание, правку, удаление и health-check. Валидация на сервере
принимает только абсолютные `http/https` URL, непустой набор ролей и `kind`
`claude|codex`; health-check проксируется из `apps/server/src/routes/admin.ts` в
`GET /v1/health` исполнителя с Bearer-токеном и таймаутом 5 секунд.

Запись реестра всё ещё одна на один `kind`, но один и тот же runner можно
завести двумя строками (`claude` и `codex`) с общим `base_url`/`token`;
доступность считается именно для пары (строка, kind) по `bins[kind]` и статусу
логина этого CLI. Default-запись уникальна только внутри `kind`.

Реестр участвует в реальных ходах. Настройки пользователя хранят
`settings.llmEngineId`, разговор — nullable-переопределение
`conversations.llm_engine_id`, а CI-ран фиксирует снимок `ci_runs.llm_engine_id`.
Резолвер проверяет `kind`, `enabled` и `allowed_roles`; недоступный выбор заменяет
на default (или первый доступный) того же kind. В чате пометка о подмене
добавляется прямо в сохранённый ответ, в CI — событием
`run.llm_engine_substituted`. Серверный `GET /api/llm-engines` отдаёт роли только
доступные записи без URL и токена; PUT настроек и PATCH разговора повторно
проверяют выбор, поэтому UI-фильтр нельзя обойти прямым запросом. Селекторы есть
в общих настройках, настройках разговора и повторе model-work CI-рана.
Compose по умолчанию направляет Claude и Codex в `runner-work`, а
`runner-personal` доступен для регистрации личной подписки через реестр.

## Контракт живёт в shared

The Core Claude sink copies a supplied `costUsd` into `claudeSessionCostUsd` before delivering completion metadata. The last call's input token count is reported separately as `contextInputTokens`.

`LlmRequest`, `LlmClient`, `LlmStreamHandlers` переехали из
`apps/server/src/claude/types.ts` в `packages/shared/src/llm.ts`: у контракта два
берега — промпт собирает сервер, argv по нему собирает исполнитель.
`claude/types.ts` остался реэкспортом, чтобы десятки импортов сервера не менялись.
Там же — `LlmRunBody` (тело `/v1/run`), кадры `LlmRunFrame`, `parseLlmRunFrame`,
`LlmRunnerHealth`, пути `LLM_RUNNER` и заголовок `x-run-id`. Туда же ушёл
`kbToolHint`: системный хинт про `mcp__kb__*` попадает в argv, а argv собирает
исполнитель.

Core's `RemoteLlmClient` spreads the complete `LlmRequest` into the
`/v1/run` body, including `previewMcpUrl` and `previewSurface`.
The surface union now includes `make-preview` for the user's open Make iframe.
Core assembles the Make-specific capability/closed-preview instructions in
`turns.ts`; bound Reader sessions retain `panel`/`chromium`.

## Исполнитель ничего не разбирает

`POST /v1/run` отдаёт NDJSON из сырых строк: `{t:'out',s}` — строка stdout,
`{t:'err',s}` — stderr, `{t:'exit',code}` — конец. `stream-json` Claude и JSONL
Codex парсит сервер (`packages/shared/src/streamJson.ts`, `codexStream.ts`), и это
намеренно: иначе смена формата вывода CLI ломала бы протокол, а исполнителя
пришлось бы разворачивать синхронно с сервером.

Отсюда требование к транспорту: Fastify-ответ **захватывается**
(`reply.hijack()`), строки пишутся в сырой `ServerResponse` по одной, заголовки
выталкиваются сразу (`flushHeaders`), Nagle выключен. Иначе живой стрим ответа
собрался бы в буфер и приехал в браузер целиком после конца хода.

`claudeArgs(req)` и `codexInvocation(req)` вынесены из CLI-классов и вызываются
двумя путями (класс с разбором и сырой ран), чтобы сборка argv и добавки к
системному промпту не разъехались в двух копиях.

Здесь же решается, чем модель фактически вправе работать на удалённой машине, и
цена ошибки тут не отказ, а молчаливый откат к дорогому поведению. `claudeArgs`
кладёт в `--allowedTools` ВСЕ инструменты сервера `remote` (`bash`, `read`,
`image`, `grep`, `edit`), а не один `bash`: в headless (`claude -p`) этот флаг — allow-list
АВТООДОБРЕНИЯ, и инструмент, которого в нём нет, модели объявлен, но каждый его
вызов упирается в неодобренное разрешение. Внешне это неотличимо от «модель
предпочитает bash». Симметрично устроены добавки к системному промпту обоих
движков: они называют файловые инструменты поимённо (`mcp__remote__read`/`image`/`grep`/
`edit` у claude, `read`/`image`/`grep`/`edit` того же сервера у codex — allow-list у него
нет, вызовы MCP идут с bypass, но без упоминания модель знает только про `bash`)
и прямо запрещают читать и править файлы через `bash`. Режим «План» говорит то же
самое: читать — `read`, искать — `grep`, а `bash` остаётся для `ls` и истории git.
Запрет чтения через `bash` с тех пор стал техническим (гейт в самом MCP-инструменте,
см. `machines.md`), и промпты обоих движков предупреждают об этом заранее — «мост
отклонит и вернёт готовый вызов `read`, а пайплайны и `grep -r` работают как
обычно»: отказ, которого модель не ждала, она тратит ход на попытки обойти.
Чем это обошлось в деньгах — `llm.md` и раздел про замер в
[ci-runner.md](ci-runner.md). Тесты `claudeCli.test.ts`/`codexCli.test.ts`
проверяют и allow-list, и упоминание инструментов в промпте: иначе регрессия
снова пройдёт незамеченной. `image` отдельно возвращает MCP `ImageContent`: бинарные
данные не превращаются в текстовый вывод, а имя разрешается по вложениям хода,
рабочему каталогу и папке проекта. CLI-хинт закрепляет тот же порядок, прямую
передачу результата image-инструментам и разные сообщения для отсутствующего и
неподдерживаемого файла.

`LlmRequest.cwd` is interpreted by the HTTP runner: `RunManager` validates the
desired directory on its own host and omits an unavailable path from `spawn`
instead of failing with `ENOENT` or `EACCES`.

Attachment preparation is shared by all execution paths. The producer sends
`serverPath`, `runnerName`, and `dataBase64`, and must mention the exact
`serverPath` in the prompt. `prepareLlmAttachments()` materializes the files in
a temporary `voicechat-llm-run-*` directory and replaces those prompt paths
with readable local paths. Embedded `ClaudeCli` and `CodexCli` invoke the helper
directly; HTTP `RunManager` uses it before building argv. Every path removes the
directory on completion, failure, or cancellation, while the HTTP path also
covers client disconnects and orphan expiry. `preserveServerPath` keeps a remote
machine path authoritative and appends a separate visual-copy mapping for the
model.

## Ран не переживает своего клиента

Отмена — `DELETE /v1/run/:id`: `killCliChild` (SIGTERM, через 5 с SIGKILL).
`{stopped:false}` значит «такого рана уже нет», это не ошибка: повторная отмена
безопасна, а сервер зовёт её и после самостоятельного завершения хода.

Два механизма против брошенного процесса:

- **обрыв соединения** (`close` на ответе) гасит CLI сразу — обычный случай
  перезапуска сервера;
- **таймаут-сирота**: если кадр лёг в буфер сокета и клиент не вычитал его
  `VC_RUNNER_ORPHAN_MS` (30 с), исполнитель убивает CLI сам. Живой, но не читающий
  клиент по-другому не детектируется, а брошенный ход жжёт токены подписки до
  конца разговора модели с собой.

Повторный `POST /v1/run` с уже живым `runId` — 409 `run_exists`: иначе второй
процесс занял бы тот же адрес, и первый остался бы без способа его погасить.

`id` рана известен клиенту до первого байта вывода (заголовок `x-run-id`, а лучше
свой `runId` в теле) — иначе отменить ход, пока модель думает, было бы нечем.

## Доступ и профили

Весь `/v1/*` закрыт одним Bearer-токеном (`VC_RUNNER_TOKEN`, сравнение за
постоянное время). Пользователей у исполнителя нет: клиент один — сервер, токен
лежит в его реестре. Без токена процесс не стартует: открытый `/v1/run` — это
shell на машине.

Профили CLI (`cli-users/<base64url(логин)>` внутри `VC_DATA_DIR`) живут внутри
исполнителя; сервер передаёт только `userId`, о внутренних путях профиля не
знает. `GET /v1/auth/status` читает `~/.claude/.credentials.json` и
`~/.codex/auth.json` уже из профиля конкретного пользователя на стороне
исполнителя, а `GET /v1/files/read` разрешает чтение только внутри allowlist-root
этого профиля и режет traversal/symlink escape, директории и файлы больше 32 MiB.

Проводник CC/Codex тоже читается только здесь. `ccSessions.ts` и
`codexSessions.ts` отдают прежние формы `projects / sessions / transcript / usage`,
но live-tail больше идёт по SSE. `watch*FromOffset()` принимает смещение из
`Last-Event-ID`, дочитывает только аппенднутый хвост jsonl и позволяет серверу
переподключаться без потери tail.

`GET /v1/health` по-прежнему отдаёт бинари, версии, статус входа обоих CLI и
число живых ранов; `ok` — «есть хотя бы один рабочий бинарь», потому что
`runner-personal` штатно может не нести Codex вовсе. В compose это достигается
сборкой `llm-runner-runtime` с `INSTALL_CODEX_CLI=0` и `VC_CODEX_BIN=/bin/false`.
