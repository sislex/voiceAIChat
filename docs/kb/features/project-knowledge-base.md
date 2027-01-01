---

id: project-knowledge-base
title: База знаний проекта
kind: feature
areas:
  - packages/knowledge/src
  - packages/kb-tools
  - docs/kb/modules.md
  - scripts/kb-search.mjs
  - apps/server/src/kb
  - packages/shared/src/kb.ts
symbols:
  - FileKnowledgeBaseService
  - ScopedKnowledgeBase
  - buildKbAutoContext
  - prepareKbQuery
  - areaTouchesPath
  - KbResearchManager
  - LlmKbReranker
  - KnowledgeBase
protocols:
  - GET /api/kb/status
  - GET /api/kb/topics
  - GET /api/kb/search
  - GET /api/kb/context
  - POST /api/kb/modules/reconcile
  - GET /api/kb/documents/:id
  - POST /api/kb/documents
  - DELETE /api/kb/documents/:id
  - POST /api/projects/:id/kb/research
tags:
  - documentation
  - search
  - bm25
  - agents
aliases:
  - KB
  - знания проекта
  - поиск по проекту
packages:
  - shared
  - server
  - ui
related:
  - kb-workflow
  - kb-usage
  - llm
  - protocol
---

# База знаний проекта

The stand agent recognizes the minimal stand recorded in
`run/minimal-stand.json` when its absolute workspace exists and both ports
are valid. It queries Core health for the running version and commit.
For release deployment, `release_not_ready` can include `readyReleaseId`
when a recent ready record exists for the same version.

## Studio and shared mode boundaries

`kb/kbMcp.ts` can expose `capability_load` when the resolved conversation
mode offers skills or scenarios. It resolves IDs against that mode's
capabilities. The turn's broker entry keeps `loadedCapabilityIds` across
MCP requests. Direct and embedded skills share this set. Only the first
delivery calls `onSkillLoaded` with the expanded full skill for the turn log.
Repeated skills and scenarios return a one-line acknowledgement. A new
turn starts with a fresh entry.

Studio knowledge has its own versioned storage and access
checks outside the document index. Project rules require an explicit
project context and active membership on each lookup. Publishing a personal
revision creates a new entry without copying private history.

## Versioned descriptions and stand discovery

Core binds the current attempt's builtin text set before registering KB tools.
`packages/knowledge/src/mcp.ts` accepts an optional description resolver,
defaulting to identity; Core supplies it for search, document and topics.
Queries, usage recording, disabled-context checks and tool schemas retain their
existing behavior. Core-local runtime/settings/machines/projects, release and
machine-stand tools also resolve descriptions through this set.
See [built-in runtime](../server-internals.md#built-in-text-runtime).

`kb/standAgent.ts` discovers a minimal development stand from
`~/.sislexa/run/minimal-stand.json`, validates its absolute workspace and ports,
and adds running Core version/commit from health to stand descriptions.
`standCommand` compresses the program before transferring it to the agent to
fit Windows command-line limits. This changes neither the requested stand
operation nor the tool's authority.

## Source ownership and freshness

Core supplies `registerKbTools` with a description resolver for search,
document and topics. It reads the turn's built-in text overrides via
`descriptionFor`. Without a resolver the knowledge package keeps its
default descriptions. Tool names, schemas and the usage tracker are separate
from the description resolver.

The indexing/search implementation lives in `packages/knowledge/src`; Core's
`apps/server/src/kb` supplies filesystem, Git, persistence and authorization
adapters. The local maintenance/search CLI lives in `packages/kb-tools`.
This topic tracks those implementations and the module-source configuration map.
The Markdown corpus is input data, not the implementation area: including all
of `docs/kb` also included this topic's own checked marker, so each verification
commit immediately made it stale again.

Review since `592879f34` found one runtime change in the KB area:
`registerKbResearchRoutes` accepts an absent research manager. POST then returns
503 `auxiliary_model_disabled`; authorized GET returns null. When research is
available, project-membership checks and the existing start flow remain in force.
Operator handoff only adds knowledge documents; it does not change KB search,
module fetch or visibility behavior.

The maintenance CLI's same-commit freshness rule excludes area commits that
also modify the topic being checked. `touch` records HEAD; later source-only
commits still invalidate the topic. `packages/kb-tools/cli.test.mjs` commits
reconciliation separately before its stale-source fixture and checks the
`после проверенного SHA:` row delimiter. See
[the maintenance workflow](../kb-workflow.md#scoped-owner-gate-diagnostics-sk-115).

## Portable stand exclusion and per-turn tools

Core supplies the KB registration callback for versioned built-in tool
descriptions. Machine stand tools resolve their descriptions through
`descriptionFor`, including the attached variants of `stand_sync_dev` and
`make_stands`. The Markdown index is independent of
[user memory](../server-internals.md#user-memory).

If a deployment ID is ineligible, `release_deploy` checks the latest 20 project releases for another ready record of the same version. It can return `readyReleaseId` with `release_not_ready`. It does not deploy that alternative automatically.

On turns with a conversation ID, database and machine service, the KB MCP
registers [machine stand tools](../server-internals.md#machine-stands-in-chat)
outside the operator check. The `machine_stands` tool accepts a machine name or ID. The tools use the turn owner's identity and are
excluded from Core read-only sessions.

In `kbMcp.ts`, a resolved operator context with injected operator dependencies
registers the operator tools and supplies the confirmation guard to the release
tools. Core's KB MCP exposes those project release actions through
`apps/server/src/kb/releaseMcp.ts` when the Kanban bridge is available.
`release_create` requests a version branch from main, `release_status` checks
the project’s release, and `release_deploy` requires a ready release with a SHA.
For operator deployments, Core checks the project, release ID, ready status, SHA
and matching `release/x.y.z` branch before asking for confirmation. It reads the
record again on each call. The version and SHA come from that record.
See [tool authorization and confirmation](kb-usage.md#режим-оператор).

The maintenance CLI topic walk (`packages/kb-tools/kb.mjs`) and search/preparation
walk (`packages/kb-tools/search.mjs`) skip entries named `.stand`, including when
a custom KB root contains local development clones. This applies to the CLI;
it does not change runtime module registration or document visibility rules.

`packages/knowledge/src/mcp.ts` accepts `KbToolEntry.disabledTools` for `search`,
`document` and `topics`. Each handler rejects its disabled operation with an MCP
error before querying the KB; enabled tools keep the same scoped view. The Core
broker regression covers a disabled `topics` call alongside an enabled `search`.

## Repository modules

`ModuleKnowledgeBaseService` indexes Core's `VC_KB_ROOT` (default `docs/kb`)
as the reserved module `core`. Additional sources are an array in
`$VC_DATA_DIR/kb-modules.json`. `VC_KB_MODULES`, when set, replaces that array
with JSON from the environment; an empty array leaves only Core. Restart Core
after changing the environment source list. Example:

```json
[{"id":"make","title":"Make","repository":"https://github.com/sislex/make.git","ref":"main","path":"docs/kb"}]
```

Without `VC_KB_MODULES`, Core reconciles the checked-out
`docs/kb/modules.md` ownership table at startup and on admin-only
`POST /api/kb/modules/reconcile`. The response is the current module list;
registration starts indexing in the background, so registration success does
not mean the remote repository has already been fetched. The strict parser
accepts rows naming `<module>:README.md` at `docs/kb`, skips rows marked `нет`,
and rejects malformed maps before changing registrations. Owner repositories
use `https://github.com/<owner/repo>.git`, ref `main`, path `docs/kb`, and the
first column's stable module ID. This registers every table row with an owner KB: `core-ui`, `make`, `agent`,
`playwright-reader`, `web-reader`, `kanban`, `llm-runner`, `image-studio`, and
`voice`, without projects. The `core` row resolves to the built-in module.
Existing generated IDs for these same sources migrate to the owner ID;
an occupied ID belonging to a different source fails reconciliation.

The existing `kb.ensureModule` registration path recognizes
`sislex/voiceAIChat` as built-in `core` (including HTTPS and Git SSH shorthand)
and never registers another copy. Reconciliation removes old Core repository
registrations and their indexed documents while preserving unrelated sources.
Repeated and concurrent reconciliations are idempotent. When `VC_KB_MODULES`
is present, reconciliation leaves its list untouched, including any existing
duplicates; runtime registration restrictions remain in force.
Startup reconciliation failures emit a sanitized warning and keep Core
available; the admin route returns a sanitized 500 and can be retried after
correcting the map or source conflict. Non-admin requests return 403.

Module IDs are lowercase slugs and must be unique. Repositories use HTTPS
without embedded credentials (absolute local repository paths support testing
and local mirrors); docs paths must stay inside the checkout. Credentials come
from the existing Git credential helper store (`git credential fill`) or the
existing `VC_GITHUB_TOKEN` integration setting for `github.com`. The service
passes credentials to Git in process environment configuration, never URL,
command arguments, on-disk Git configuration, API responses or log messages.
It does not create or modify credentials. Inbound project integration tokens
are stored as hashes and are not Git hosting credentials.

Each remote source has a shallow, sparse checkout under
`$VC_DATA_DIR/kb-cache/<id>`. Startup triggers a refresh; subsequent checks run
every ten minutes (`VC_KB_REFRESH_MS` overrides the interval). Git fetches the
configured ref with depth one and requests blob filtering; sparse checkout
materializes only the docs subtree. A changed SHA is fully parsed before its
in-memory index replaces the previous generation. Unchanged SHAs retain the
index timestamp. Concurrent refresh requests for one module share the same
operation. A failed fetch or parse keeps the last successful in-memory index,
SHA and timestamp, with `status: failed` and a constant sanitized `error`.
Remote indexes are rebuilt at process startup; cached Git objects are reused.

`GET /api/kb/modules` returns the module list, status, indexed SHA and Unix
millisecond timestamp. `POST /api/kb/modules/:id/refresh` is admin-only and
returns the resulting module state (404 for an unknown module). A failed
refresh is represented by the returned state rather than raw Git diagnostics.

File IDs are `<module>:<relative-path.md>`; `sourcePath` is relative to the
source repository. Old unprefixed Core IDs, including frontmatter IDs and
extensionless paths, continue to resolve. Database document IDs stay unchanged.
Topics, search and context REST queries accept `module`; MCP `topics`, `search`
and `document` accept the same optional filter. MCP `document` also accepts a
non-negative `offset`: when a section is longer than 8000 characters, the response
contains the next offset and the caller can retrieve the remainder without losing the
tail of a long single section. No filter searches all visible modules; an unknown
module produces an empty result. File modules have the same public `usage` visibility
as Core's existing files; `access.ts` is unchanged. The module filter narrows results
and excludes unassociated database articles.

Auto-context first puts the module matching the authorized current project's
Git repository (or the repository explicitly supplied in the internal KB view).
It reserves part of the character budget and, when the main module produced useful
context, adds compact links to relevant sections from other modules. If the main module
has no useful context, the normal visible search still supplies the result.
SSH-style and HTTPS project URLs match the same configured repository.

Implementation and operator commissioning are separate: deploying the code
does not register production sources or provision tokens. Operators supply the
source list and existing Git access, then verify module status after startup.

Kanban registers repository knowledge bases through the Core RPC methods
`kb.ensureModule({ repository, ref?, path?, title? })` (defaults `main`, `docs/kb`;
returns the existing module when the same repository, ref and path is already
registered), `kb.removeModule(id)` and `kb.modules()`. Registration validates
the source like the file configuration, persists the list atomically to
`<VC_DATA_DIR>/kb-modules.json` and starts indexing in the background. Core owns the repository fetch after this RPC boundary; a Kanban consumer registers the source rather than cloning it into Kanban's project workspace. An `ensureModule` response may still have `status: indexing`, so callers must not treat a returned module ID as proof that its documents are ready; inspect module status/indexed SHA before using it. When
`VC_KB_MODULES` is set, the list is managed by the environment and registration
fails with `kb_modules_managed_by_env`; module `core` cannot be removed.

The server image installs `git` for module fetches. Private repositories need
`VC_GITHUB_TOKEN` (read access to the module repositories) in the Core environment;
without it a module stays `failed` with `KB source fetch failed`. In production the value comes
from `/etc/voicechat/production.env`; `docker-compose.yml` passes it to the `voicechat` service
(before 0.1.413 only the `kanban` service received it, so private modules such as Make failed).

## Implementation ownership and freshness

`buildKbAutoContext` forces `KbView.lexicalOnly=true` before retrieval so automatic
injection does not wait for an LLM reranker. `ScopedKnowledgeBase` propagates this
view to the base service and skips its fusion reranker; the file service also
omits its reranker. Explicit search keeps reranking unless lexical-only was
requested. This changes latency and ranking for automatic context, not visibility.

The effective conversation configuration can disable search, document and
topics individually. `KbToolEntry.disabledTools` is enforced by
`packages/knowledge/src/mcp.ts` before lookup or usage tracking. Core computes
this list after Required inheritance in `turns.ts`; it also disables automatic
KB context and tools in Chat mode.

`packages/knowledge/src` owns indexing, scoped visibility, source snapshots,
auto-context and read-only MCP definitions. Core's `kb/` files provide host
adapters, HTTP transport, usage persistence and research. The `kbRpc` decorator
uses the Shared RPC registry with live host identity; request filters cannot
supply a different viewer. UI implementation belongs to `sislexa-core-ui`.

Runtime indexing does not infer `freshness: current` from frontmatter `updated`:
a timestamp alone does not prove that the checked Git SHA and declared areas still
match. File documents therefore report `unknown` until a verified freshness signal
is supplied; the maintenance CLI remains responsible for checked SHA and area
validation.

Freshness tracks the executable package and host adapters plus `docs/kb/modules.md`,
which is parsed as runtime registration input. It does not track all of `docs/kb`:
a content edit or freshness/log commit is not a change to the KB implementation,
and that self-reference would make this topic stale immediately after its own
reconciliation commit. The index is already excluded by the checker itself.

The 0.1.1 maintenance CLI excludes area commits that also update the same topic.
A later code-only commit still makes it stale, even if another topic was updated
in that commit. `touch` records the current HEAD; this permits a combined
code/topic commit without immediately invalidating that topic. See
[maintenance workflow](../kb-workflow.md#reconciliation-after-repository-extraction).

Module registration does not prove content availability. If an owner document is
missing from search, inspect `/api/kb/modules` for its indexed SHA/status before
assuming that its topic was removed; refresh failures preserve the last successful
snapshot. Keep Core migration notes until the owner KB actually covers them.

## Назначение

База знаний быстро отвечает, как реализованы фичи voiceAIChat, где находятся ключевые символы и какие протоколы используются. Repository Markdown is versioned through Git review. Personal and project articles
also live in `kb_documents`; authenticated write/delete APIs enforce their scopes.
Code remains authoritative when documentation disagrees with implementation.

When the KB root resolves to `GATE_REPOSITORY_ROOT`, the CLI builds the Markdown
index in memory. An isolated fixture with its own repository root still writes
its configured index. See [KB workflow](../kb-workflow.md#как-обновлять).

Генерируемый `docs/kb/README.md` исключён из Git pathspec расчёта свежести тем. Иначе тема с широкой областью `docs/kb` считала commit самого индекса новым изменением, следующий `kb:index` снова переписывал индекс, а release-ворота БЗ образовывали бесконечную петлю.

## Три раздела и доступ

Знания разделены не по теме, а по видимости (`KbScope` в `packages/shared/src/kb.ts`):

- **«Использование»** (`usage`) — как пользоваться sislexa. Живёт в файлах `docs/kb/*.md`,
  одинаково для всех пользователей, правится коммитом в репозиторий.
- **«Настройки пользователя»** (`user`) — персональные знания о настройках и
  предпочтениях. Строка в `kb_documents` с `owner_id`; видит только владелец.
- **«Разработка проекта»** (`project`) — знания по разработке конкретного проекта.
  Строка в `kb_documents` с `project_id`; видят только участники проекта.

Единственное место, где решается видимость, — `ScopedKnowledgeBase` (`apps/server/src/kb/scoped.ts`)
поверх файлового источника. Он получает «вид» пользователя `KbView` (`kb/access.ts`):
логин + список его проектов. Фильтры `scope`/`projectId` в запросе **сужают** выдачу и
никогда её не расширяют, поэтому обойти доступ подстановкой чужого `projectId` нельзя:
маршрут отвечает 403 (`db.getProject(uid, projectId)`), а сервис на всякий случай ещё раз
проверяет вид и отдаёт пусто. Чужая статья по прямому id неотличима от несуществующей (404).

Тот же вид получают ход модели (авто-инъекция контекста в `turns.ts`) и инструменты
`mcp__kb__*` (`kbMcp.ts`, `viewOf`): модель видит общий раздел, персональные знания
владельца чата и знания проекта этого чата — не больше.

Статьи из БД разбираются тем же кодом, что и файлы (`packages/knowledge/src/engine.ts`),
а кэш пересобирается по версии набора (`db.kbDocumentsVersion()` — количество + максимум
`updated_at`). BM25 внутри файлового и хранимого корпусов считается отдельно; итоговую
выдачу `ScopedKnowledgeBase` объединяет Reciprocal Rank Fusion по позициям, сохраняя
порядок reranker каждого источника, и при наличии reranker делает общий финальный проход.
Численные BM25 score разных корпусов напрямую не сравниваются.

Точное совпадение пути, символа, протокола или alias назначается одному наиболее
релевантному разделу документа, а не всем его chunks. Markdown-заголовки внутри fenced
code не индексируются; повторные заголовки получают уникальные anchors с числовым
суффиксом. Поиск и MCP-чтение используют один парсер anchors.

## Скелет раздела при создании проекта

`createProject` в одной транзакции с колонками доски заводит обзорную статью-заготовку
`Разработка: <проект>` (`projectKbSkeleton`). Раздел не бывает пустым, и «Исследовать
проект» есть что обновлять, а не только создавать.

## Исследовать проект

`POST /api/projects/:id/kb/research` (кнопка в UI БЗ) запускает `KbResearchManager`
(`kb/research.ts`): один ход инъектируемого `LlmClient` с проброшенным remote-bash MCP на
машину проекта (`readOnlyRemote`), промпт — правила ведения базы из `kb-workflow.md` плюс
id уже существующих статей. Модель возвращает JSON со статьями, **запись делает сервер**
(`db.saveKbDocument`), поэтому раздел, владелец и проект статьи не зависят от того, что
придумала модель; неизвестный id превращается в новую статью, а не переписывает чужую.

Прогон длинный, HTTP его не ждёт: состояние живёт в памяти процесса (как реестр ходов),
UI опрашивает `GET` того же маршрута раз в три секунды и по завершении перечитывает список.

## Поток поиска

Серверный `FileKnowledgeBaseService` рекурсивно читает разрешённые Markdown-документы, разбивает их по заголовкам и строит индекс в памяти. Точные совпадения `symbols`, `aliases`, `areas` и `protocols` получают приоритет, затем применяется BM25-подобное ранжирование текста.

Бусты считает `exactBoost` (`kb/engine.ts`) на двух уровнях. Совпадение всей строки запроса — сильнейший сигнал (12/10/9/9). Фразовый запрос целиком не равен ни одному symbol/alias, поэтому отдельно учитываются токены запроса (тот же `tokenize`, что и у текста): точное равенство токена элементу `symbols`/`aliases`/`protocols` и «обратное вложение» пути — токен-путь из запроса, начинающийся с `area` (в запросе `packages/ui/src/components/kanban/TaskModal.tsx`, в `areas` — `…/kanban`). Токенные веса ниже (6/5/6/4), их сумма ограничена потолком 12, чтобы набор совпавших токенов не перебивал осмысленный BM25-текст. `matchTypes`/`explanation` результата отражают вид совпадения (`symbol`/`path`/… вместо `lexical`) — панель «Использование БЗ» показывает их как факт.

Если точного сильного результата нет и включён `VC_KB_RERANK_PROVIDER`, до 15 lexical-кандидатов получает `LlmKbReranker`. Он запускает отдельную сессию Claude/Codex без инструментов и возвращает только разрешённые chunk ID. Ошибка CLI оставляет исходную BM25-выдачу.

## Контекст агента

`GET /api/kb/context` и `npm run kb:context -- "задача"` возвращают до пяти найденных разделов. Context-бандл, в отличие от `kb:search`, содержит их полный текст: поисковая выдача сохраняет короткий `excerpt`.

При авто-инъекции первые один-два раздела попадают в промпт целиком, а следующие — компактными строками `Заголовок / Раздел · documentId#anchor`, по которым модель может вызвать `kb:document`. Общий готовый блок, включая заголовок и разделители, не превышает `KB_AUTO_CONTEXT_BUDGET` (3500 символов); телеметрия считает длины реально выбранных блоков и оценку токенов как `ceil(chars / 4)`.

Раздел, который в бюджет не влез, инъекцию не отменяет. Первый блок в этом случае обрезается по границе слова и получает ссылку «целиком — kb:document», остальные превращаются в те же компактные строки. Обрезка разрешена ТОЛЬКО первому блоку: иначе инъекция дотягивала бы бюджет до потолка на каждой задаче. Раньше цикл на первом же слишком большом разделе прерывался с пустым результатом — high-confidence выдача из разделов по 4–7 тысяч символов превращалась в молчание (CHAT-68).

Дорожек поиска две (`kb/taskQuery.ts`). Основная — лексическая по прозе запроса. Если она пуста или не дотянула до порога, идёт кодовая: `paths` и `symbols` из текста одним запросом, и из выдачи остаются только разделы с точным совпадением метаданных или с `areas`, задевающими упомянутый путь (`areaTouchesPath`). Порог уверенности кодовой дорожке не нужен — совпадение по `areas`/`symbols` и есть тот самый точный сигнал. `TurnManager` автоматически добавляет bundle только для разговора с `kbContextMode=auto` и только при высокой уверенности. `manual` фонового контекста не добавляет, но выдаёт модели инструменты `mcp__kb__*` (`off` — ничего); каждое обращение попадает в телеметрию панели «Использование БЗ» — см. `features/kb-usage.md`.

Для CI-рана телеметрия хранит у каждого выданного раздела снимок `relatedFiles`
(это `areas` документа). После рана сервер сопоставляет их с файлами, которые
модель открывала инструментами, и сохраняет только агрегат попадания. Так правки
ранжирования можно оценивать по фактическому исследованию кода, не сохраняя
второй полный журнал путей; отсутствие БЗ или логов даёт пустую метрику.


## API и UI

Маршруты `/api/kb/*` защищены общим Bearer guard. Контракт находится в `packages/shared/src/kb.ts`, web-мост — в `packages/ui/src/remote/httpApi.ts`. Пункт «База знаний» в Sidebar открывает общий `ToolFrame`: фильтры, результаты с объяснением совпадения и Markdown-документ со связанными файлами.

## Подготовка перед сборкой

`npm run kb:prepare` атомарно создаёт `generated/kb/{manifest,documents,lexical-index}.json`. `npm run kb:verify-prepared` проверяет content hash. Сетевые вызовы и CLI при подготовке не используются; reranking выполняется только runtime.

Агентские команды: `kb:search`, `kb:context`, `kb:impact`. Последняя сопоставляет Git diff с `areas` и рекомендует статьи для сверки, но не блокирует работу.

## Как расширять

Новая пользовательская фича получает карточку `docs/kb/features/<id>.md` с `areas`, `symbols`, `protocols`, aliases и связанными статьями. Большие фрагменты кода в KB не копируются: документ объясняет поток данных и указывает источник.

Настоящий vector search можно позднее добавить за интерфейсом semantic search, не меняя Markdown, REST-ответы или UI. В MVP используется BM25 с выборочным LLM-reranking, потому что Claude/Codex CLI не предоставляют embeddings.

## Тесты

`apps/server/src/kb/service.test.ts` проверяет точный символ, русский lexical-поиск, budget и reranking. `packages/knowledge/src/taskQuery.test.ts` — разбор описания на прозу и код (шум вроде `read`, `cat -n`, `${режим}` в символы не попадает). `packages/knowledge/src/autoContext.test.ts` — бюджет, обрезка первого блока, кодовая дорожка и причина пустой выдачи. `kb/taskInjection.test.ts` — регрессия на дословных описаниях CHAT-54/68/70 по настоящей `docs/kb`: на кодовых описаниях инъекция обязана быть непустой. `kb/access.test.ts` — контроль доступа: не-участник не достаёт знания чужого проекта ни фильтром, ни по id, ни широким поиском; персональные видит только владелец; скелет появляется у нового проекта. `kb/research.test.ts` — разбор ответа модели и запись статей (CLI мокается). `KnowledgeBase.dom.test.tsx` проверяет три раздела, выбор проекта, запуск исследования и запись своей статьи.
