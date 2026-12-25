---
updated: 2026-12-25
checked: e681f8e12
title: Конвенции: код, тесты, гейты, коммиты
areas:
  - package.json
  - packages/shared/tsconfig.json
  - apps/server/tsconfig.json
  - scripts/application-gate.mjs
  - scripts/quick-gate.mjs
  - scripts/task-gate.mjs
---

# Конвенции: код, тесты, гейты, коммиты

## Ветки задач канбана

A Kanban task branch is created from the project's remote base branch
(`origin/<ciBaseBranch>`). sislexa projects use `ciBaseBranch = dev`, so task
branches start from `origin/dev`. The merge run merges the task branch into
that same base branch (`dev`). Moving changes from `dev` to `main` is a separate
step through promotion or a pull request.

The task gate computes the merge base with the specified base revision.
For an empty diff or changes confined to `docs/` and root Markdown files,
`scripts/task-gate.mjs` schedules only `npm run kb:check`. The workflow can
still fail its separate strict KB check after a successful task gate.

The scoped strict check treats a stale topic as pre-existing only while none of
its `areas` differ from the target branch. Therefore an empty task diff does
not waive reconciliation when the target moved a tracked path. For example,
the Core UI pin in `origin/dev` changed `package.json` and `package-lock.json`;
topics tracking those files required a separate review even though the task
diff itself was empty. Diagnose this case by comparing each stale topic's
`areas` with the target branch, not only with the task branch.

## Перенёс правки на свежий main — прогони гейт заново

Зелёный гейт действителен только для той базы, на которой он выполнялся. Если
правки готовились в отстающем дереве, а потом переехали на актуальный
`origin/main` (`git switch -c … origin/main`, rebase, перенос патчем), гейт надо
повторить: у соседней ветки мог измениться тест или фикстура, которых в старой
базе не было. Так в релиз уехало падение `taskPreparation.test.ts`
(`expected 'blocked' to be 'success'`): требование обязательного UI-сценария
готовилось на старой базе, а чужой коммит успел добавить в этот тест
`uiImpact: 'existing_components'` — обе ветки были зелёными по отдельности, а
вместе дали семантический конфликт, которого не видит ни один PR-гейт.

## Код

- The root manifest pins Core UI and Agent as separate versioned vendor archives;
  Make and Make Contracts use matching release versions. A pin-only change to
  `package.json` falls within this topic's review scope and can affect KB
  freshness even when gate scripts and TypeScript configurations are unchanged.
  Compare the manifest with the topic's checked revision during review.

- **Write new comments and documentation in English.** Explain decisions and
  pitfalls rather than restating the code. Keep file introductions brief and
  follow the surrounding comment density. Effective 2026-09-11, Make maintains
  English comments and Markdown in `apps/make`, `packages/make-app`, and
  `packages/make-contracts`, including generated comments, exported Markdown,
  and its dedicated plans. Communicate in Russian unless the user requests otherwise.
- TypeScript strict везде; в `packages/ui` дополнительно `noUnusedLocals`,
  `noUnusedParameters`, `noImplicitOverride`.
- **Импорты**: в `apps/server` и `apps/llm-runner` — с расширением `.js`
  (`./config.js`), потому что
  запуск идёт через `tsx` в ESM без сборки. В `packages/*` — без расширений, общий
  код подключается алиасом `@shared/*` (прописан в tsconfig и в vitest-алиасах).
- Чистая логика выносится в `packages/shared` и покрывается юнит-тестами без
  моков; всё внешнее (spawn, fetch, сокет, БД) **инъектируется параметром** —
  отсюда `SpawnFn`, `BuildOptions`, `AgentSocket` и т.п. Новый модуль,
  дёргающий процесс или сеть напрямую без возможности подмены, — против конвенции.
- Keep dependencies explicit and justified. Shared declares published owner-contract
  packages; its logic remains free of DOM/network/filesystem/process access.
  Core uses npm workspaces without turbo/nx/lerna.
- Root `.npmrc` explicitly permits remote owner archives with `allow-remote=all`.
  Core's `package.json` `allowScripts` list permits `better-sqlite3`, `esbuild`,
  `electron` and `fsevents` installation scripts on npm 12. Minimal forwards the
  remote-archive flag to component installs; its stop/status paths do not install
  dependencies or require `tsx`. See [minimal installation](deploy.md#public-minimal-build-sislexa-by).

## Stand fixture conventions

The stand seed is reviewable plain SQL at `fixtures/stand/seed.sql`.
Regenerate it with `npm run stand:seed:refresh` after migrations or default-data
changes. The script uses a new temporary database, fixed fixture IDs/times and
public test-password salts, sorted COPY rows and normalized dump headers.
Create users through Identity rather than hand-maintained INSERT statements;
only the short deterministic fixture password is set with SQL.
Never use production or an existing development database as the source.
The Node test `scripts/stand-seed.test.mjs` is included in `test:tooling`;
its PostgreSQL cases require `VC_TEST_DB_URL`. See
[fixture operations](deploy.md#clean-stand-database-fixture).

## Тесты

Core unit tests live beside source as `*.test.ts` and use Vitest. Renderer DOM
tests, Storybook and Electron implementation tests belong to their owners.
Historical `packages/ui` and Electron paths below describe the former monorepo;
use the owner package instructions for those commands.

Что принято покрывать: чистые функции (`shared`) — таблицей случаев; сервер —
через `fastify.inject()` и ws-клиент с моками движков; UI — поведением
(«клик → вызван мост → изменился экран»), не снапшотами.

**Тесты менеджеров синхронизируются по состоянию, а не по паузе (2026-09-08).** База асинхронна
(на Postgres — реально), поэтому `await new Promise(r => setTimeout(r, 0))` или «два тика» после события
(onDone хода, cancel рана, статус в базе) ничего не гарантируют: утверждение должно ждать наблюдаемое
следствие — `await turns.idle()`, `vi.waitFor(async () => expect(await db….).toBe(…))`, пустой
`activeRunIds()`, терминальный статус релиза. Transport `open` does not mean
that server subscriptions are ready. `claude.active` confirms only the turn
feed and is sent before `resumeQueues` and the awaited agents snapshot. In
`eventsDelivery.test.ts`, `connect` waits for the `agents` frame before
publishing a Kanban notification: `session.ts` sends that snapshot after the
last awaited setup step, then installs notification and board listeners in the
same synchronous continuation. Expected notification frames are also awaited
with `vi.waitFor`; this readiness barrier, rather than a transport event or a
fixed delay, is what makes the test portable between SQLite and Postgres. То же правило и для
тестов межпроцессных мостов: RPC зеркала (`machinesBridge/httpMachines.test.ts`) — настоящий HTTP-запрос к
фейковому соседу, события — кадр WebSocket, и фиксированная пауза здесь такой же таймер. Пауза в 30 мс
проходила на свободной машине и разваливалась в полном прогоне: под параллельной нагрузкой тест падал
20 раз из 24 с пустым списком вызовов `ptyStart`, а с ожиданием состояния — ни разу (регрессия
release/0.1.265, 2026-09-08). Тесты, которым нужен сам
драйвер SQLite или файловая база, помечаются `it.skipIf(ON_POSTGRES)` с причиной; карантин «падает на
Postgres по таймингу» больше не заводим — так был пойден двойной development-ран.

```bash
npm run gate:fast                      # application checks for the working diff
npm run gate:quick -- --base <sha>      # task typecheck/build and affected tests
npm run test:files -- <files>           # focused failure rerun
npm run kb:check -- --strict           # stale topics, package coverage and links
```

`gate:all` is the complete Core gate; promotion and release run full validation.
Development uses the task's required quick gate. Core's local workspaces are
Shared, Knowledge, component-runtime, Automation Runner and Server. Agent and
Desktop are pinned owner artifacts, not extra installs under `apps/`.
`gate:fast -- --dry-run` previews application selection. A root `package.json`
change limited to npm scripts selects referenced tooling tests; it does not
force the full application gate. Other unknown/config changes retain fallback.
Development tooling uses `test:tooling:dev` plus related changed-script tests;
release plans select complete tooling. Both npm commands use the parallel
`scripts/tooling-tests.mjs` runner. Application/full gates pass related suites
through `--extra` in the same invocation. A script-only root manifest change
referencing that runner makes `gate:quick` run `test:tooling:dev` with related
suites, including the KB and Python parts. The quick executor forwards a child
gate's final `GATE-FAILED-TESTS` list instead of replacing it with an empty list.
Kanban stand browser suites are retained
in `releaseE2eFiles` and run in development only when explicitly changed.
`gate:release:full` passes `--release` to the full gate.

The separately named `gate:dev-release` script runs root typecheck, root build
and `apps/server/src/server.test.ts`; it is not the task's diff-based gate.
The current root scripts also expose `minimal:dev`, `minimal:prod` and
`minimal:stop` through `scripts/minimal.mjs`, with its regression file included
in both tooling test lists. `thin`, `thin:dev` and `thin:stop` delegate to
`scripts/thin.mjs`; `thin.test.mjs` is also in both tooling inventories.
`model:login` delegates to the standalone `scripts/model-login.mjs`; its
`model-login.test.mjs` suite is listed in both tooling inventories as a plain
Node test. The tests use temporary homes and a local Core stub; installed-provider
CLI checks require the explicit `MODEL_LOGIN_LIVE_CLI=1` opt-in.
These command additions do not change application ownership.


## Portable stand exclusions

`.stand/` contains independent development clones and generated state. Core's
TypeScript and Vitest configurations exclude it, and the Core `tsx watch` command
ignores `**/.stand/**`. Application/quick planners filter `.stand` path components;
the legacy affected-package selector treats root `.stand/` paths as harmless.
Test-file and task-test tree walks skip `.stand` directories. This prevents an
owner test such as `.stand/repos/x/a.test.ts` from entering Core's test selection.

## Покрытие: пороги по каталогам, когда пакет считать целиком бессмысленно

`packages/chat-app` — пример, когда порог на пакет ничего не защищает. `store/chatStore.ts`
(1994 строки) в покрытии своего пакета показывает 0%: его гоняют dom-тесты
`packages/ui` через домен-обёртку, а счётчик покрытия чужие пакеты не видит.
Порог на пакет пришлось бы поставить около 11%.

Поэтому пороги заданы по каталогам (`thresholds: { 'src/lib/**': …, 'src/routes/**': … }`):
чистая логика закрыта на 100% и обязана такой остаться, а стор порогом не
охвачен. Так же стоит поступать в любом пакете, где часть кода проверяется
тестами соседа.

## `noUnusedLocals` включён во всех пакетах

`apps/server` был единственным пакетом, где `noUnusedLocals` и
`noUnusedParameters` оставались выключенными, — и там же накопился мёртвый код:
неиспользуемые импорты, локальные переменные, которым только присваивают, и
целые функции, потерявшие вызывающих при переездах фич. Находилось это только
вручную, через счётчик вызовов в отчёте покрытия.

Флаги включены 1 сентября 2026; разбор дал 42 ошибки в 25 файлах. Полезное
правило из разбора: **неиспользуемый параметр не удаляется, а получает префикс
`_`** — позиция в сигнатуре значима, а имя документирует, что туда приходит.

## Инкрементальный typecheck

Во всех tsconfig, по которым идёт `typecheck`, включён `"incremental": true`. Файл
`tsconfig.tsbuildinfo` ложится рядом с конфигом и покрыт `.gitignore` (`*.tsbuildinfo`).
Выигрыш крупный и почти бесплатный: `packages/ui` — 10,2 с на холодном кеше против
1,4 с на тёплом, весь `npm run typecheck` — 47 с против 14 с. Ошибки кеш не прячет:
правка файла с ошибкой типа даёт красный прогон за 3 с.

Новый пакет тоже заводится с `incremental` — иначе он один держит гейт на десятки
секунд.

## Новая таблица — сначала владелец

Слой данных разрезан по доменам (`apps/server/src/db/repos/<домен>.ts`), и у каждой
таблицы ровно один репозиторий, которому можно в неё писать. Добавляя таблицу в
`schema.ts`, впиши её в `TABLE_OWNER` в `apps/server/src/db/ownership.ts` и положи
запросы в файл владельца; понадобилось прочитать чужую таблицу — читай через метод
владельца (`this.repos.<домен>.…`), а не `JOIN`, если это не горячий путь доски. Запись
в чужую таблицу гейт не пропустит вовсе: нужно изменить чужие данные — добавь метод у
владельца (как `tasks.unassignUserInProject` для выхода из проекта) и позови его; внутри
одного соединения он выполнится в той же транзакции. Гейт — `ownership.test.ts`, идёт в обычном `npm test` сервера.

## Async-порты БД: ловушки, которых компилятор не видит

После круга 3 (`docs/plans/db-repositories.md`) любой метод `db.<домен>.…` возвращает
`Promise`, и функции, зовущие его, стали `async`. TypeScript ловит забытый `await` только там,
где тип Promise не совпадает с ожидаемым. Молча проходят и обязательно ломаются в рантайме:
`if (!ownsAgent(u, id))` (Promise всегда истинен — проверка обходится), `'run' in result`,
`{ ...kbViewOf(db, u) }` (пустой объект), `` `${kbSummaryLine()}` `` («[object Promise]»),
`return launch()` внутри `try` (отказ уходит мимо `catch`), вызов-инструкция бывшей
синхронной функции без `await` (порядок теряется, ошибка становится unhandled rejection),
`.filter(async …)`/`.some(async …)` (всегда истина) и async-реализация под интерфейсом
`(): void` (`() => Promise<void>` присваивается `() => void`, промис теряется). Меняешь
интерфейс с `void` на `Promise<void>` — проверь каждого вызывающего. Порядок, который
раньше держала синхронность, теперь держится явно: очередь сообщений WS-сокета (`ws.ts`),
замок на выборе рана из очереди (`takeNextWaiter`), `TurnManager.idle()` для хвостов хода.
В тестах: `expect(() => f()).toThrow` → `await expect(async () => f()).rejects.toThrow`,
после события дожидайся хвоста (`await turns.idle()`), не закрывай БД раньше.

Agent WebSocket listeners in `apps/server/src/agents/wsAgent.ts` own their
promise rejections: messages are serialized, failures are logged and close only
that connection with code 1013 (retry later). This includes Identity audit RPC
failures during registration, denial and update offers. Pong failures use the
same boundary; close clears the ping timer and unregisters before awaiting the
last-seen write, whose failure is logged. Registration cannot resume after close.
`wsAgent.test.ts` runs real WebSocket connections in child Node processes with
`--unhandled-rejections=strict`, injects `DependencyUnavailable('identity')`
through the Identity RPC transport, and verifies that another connection can
register after recovery. It also covers pong/close persistence failures and an
audit failure after an update offer.

The event-handler audit found the other message boundary in `ws.ts` already
catches its queue and close-handler rejections. In `server.ts`, Identity session
verification and delegation checks catch their dependency failures, and the
account sweep has a try/catch. The machine WebSocket bus/proxy listeners perform
synchronous parsing or forwarding rather than Identity RPC calls. AgentRegistry's
change notifications accept async subscribers and log their rejected promises;
a synchronous try/catch alone does not protect the async agents-feed subscriber.


## Поток вывода команд пишется в базу через сток с обратным давлением (2026-09-08)

Чанки вывода машины приходят со скоростью сети, а запись в базу асинхронна. `onChunk: async () =>
appendCiLog(...)` без ожидания — это тысячи записей в полёте, каждая со своей копией данных: так ядро на
проде трижды упёрлось в потолок кучи. Правило: любой поток (вывод команды, дельты модели, живой лог шага)
идёт через `createChunkSink(write)` из `ci/chunkSink.ts` — он копит чанки, пишет их одной записью не чаще
интервала и держит не больше одной записи в полёте; в конце — `await sink.flush()`. Живой лог, который
переписывается целиком (`setProjectReleaseStep`), — только через сток с интервалом ≥ 1 с, и событие
таймлайна — на смену статуса, а не на каждое обновление лога.

Serializing writes alone does not bound retained output. The current Kanban
`ReleaseManager` uses a reusable 256 KiB UTF-8 tail, a bounded combined step
log and coalesced snapshot notifications (one pending notification). Full
regression stdout/stderr is written by `tee` on the execution machine outside
the temporary worktree. SISL-890 reproduces the former unbounded stage output
and database materialization; the owner repository contains before/after
allocation profiles and RSS reports in `docs/evidence/SISL-890`.
Core transport limits and slow-consumer behavior are documented in
[server internals](server-internals.md#exec-stream-memory-limits).


## Репозитории асинхронны внутри — правила слоя данных (2026-09-07)

Репозитории `apps/server/src/db/repos/*` ходят в базу через адаптер `this.sql` (`db/sql/`), а не
через `better-sqlite3`; SQL — в диалекте SQLite с `?`, различия движков закрывает адаптер
(`docs/plans/db-postgres.md`). Отсюда правила:

- **Новый метод репозитория — `async`**, каждая операция под `await`: `await this.sql.get(...)`,
  `await this.repos.projects.isProjectMember(...)`. Промис как параметр запроса компилятор не
  поймает (`SqlParam = unknown`) — гоняй аудит `promise-audit.mjs` из журнала круга или смотри
  глазами: `[.., this.someAsync(...)]` без `await` уедет в базу строкой `[object Promise]`.
- **Циклы вместо async-колбэков**: `rows.forEach(async …)` не ждёт тел, `filter(async …)` оставляет
  всё (промис истинен), `find(async …)` берёт первый. Пиши `for (const [i, row] of rows.entries())`,
  для параллельных чтений — `await Promise.all(rows.map(async …))`.
- **Транзакция — `await this.sql.transaction(async () => …)`**; внутри не ждать внешних событий
  (сеть, таймеры, колбэки сервера): у SQLite остальные запросы процесса стоят до её конца.
- **Многошаговый метод атомарен только на SQLite** — благодаря полосе (`db/sql/lane.ts`),
  методы через порты идут по одному. На Postgres этой гарантии нет: если метод читает, а потом
  пишет на основании прочитанного, оборачивай в транзакцию или опирайся на ограничения базы.
- **SQL пишется в диалекте SQLite и должен пройти транслятор** (`db/sql/dialect.ts`): `?`/`@name`,
  `INSERT OR IGNORE`, `IFNULL`, `LIKE`, скалярные `MAX/MIN`, `rowid` — можно; JSON1 и `strftime` —
  только через хелперы по движку (`ChatRepo.j`); алиасы лучше snake_case; в `ON CONFLICT … DO UPDATE`
  ссылки на текущую строку — голым именем колонки (транслятор квалифицирует). Новая таблица или
  колонка — в `schema.ts` (Postgres строится из него), ALTER в `migrate()` — вдобавок, для старых файлов.
  Проверка на втором движке: `VC_TEST_DB_URL=postgres://… npx vitest run` при поднятом контейнере.
- **Тесты**: сырой драйвер (`(db as { db }).db`) и второй `VoiceChatDb` на том же файле — после
  `await db.ready`; `await db.close()`; с изменяемыми часами (`now: () => clock`) каждый вызов
  порта под `await`, иначе тело прочитает уже переставленные часы. Подмена метода —
  `db.impl.<домен>.<метод> = async () => …` (алиас `db.sync` оставлен).

## Задачи планов: выпуск архива — шаг интегратора (2026-10-04)

Задача воркера в таблице плана (`docs/plans/<x>-vN.md`) не включает сборку и закрепление архива
контрактов (`npm run build:core-contracts -- --version … --commit …`, vendor-архив,
`dependency-snapshots.json`). Воркеру в песочнице нельзя коммитить, а provenance архива требует
закоммиченного SHA контрактов: environments-v3 B04 и environments-v4 B06 из-за этого
останавливались. B-задача — это код, тесты и KB; «выпуск и закрепление архива X.Y.Z» пишется
отдельным пунктом в «Задачах интегратора» перед задачами, которые архив потребляют.

## Быстрый гейт задачи и полный гейт фоном (2026-10-04)

Задача сдаётся по быстрому гейту (`gate:quick`: typecheck и сборка изменённых приложений, тесты
изменённых файлов и связанного кода); полный гейт идёт фоном на свежем `main` (служебная задача
`main-check` координатора) и на регрессии релиза, падение там создаёт задачу `regression`.
После исправления сначала `test:files` по упавшим файлам (`GATE-FAILED-TESTS`), затем гейт
задачи. План: `docs/plans/delivery-fast-gate.md`.

## Тесты и окружение воркера Delivery Control (2026-10-04)

Гейты задач идут в песочнице воркера macOS. Разбор 210 упавших попыток показал, что большинство
сбоев гейта — не код, а окружение. Правила для тестов и скриптов всех репозиториев:

- Писать только во временную папку системы: `os.tmpdir()` / `$TMPDIR`, никогда не в жёсткий `/tmp`
  и не в домашний каталог (`~/.cache`, `mkdtemp(homedir())`, `~/.voicechat-server`). Воркер даёт
  каждой попытке свой `HOME` в каталоге попытки, но код не должен на это рассчитывать.
- Тестовые каталоги удалять после прогона; надёжнее всего — `globalSetup` vitest с `TMPDIR` прогона
  (Kanban, worker-env-check-v1 B01).
- Браузерные тесты могут открывать несколько вкладок и контекстов: воркер запускает Chromium через
  посредника `chromium-broker` вне песочницы codex. Ссылки на `file://` к домашнему каталогу не работают.
- Модель в песочнице не запускает `npm ci` / `npm install`: зависимости ставит воркер (подготовка),
  а переустановка в песочнице удаляет `node_modules` и падает.
- Подготовка задач delivery-control: `python3 scripts/prepare-dependency-contexts.py`, затем `npm ci`;
  агент: `npm ci` и `npm --prefix` для `apps/agent-tray` и `apps/login-application`.

Метрика по дням — `~/.local/bin/sislexa-delivery-metrics` (успех попыток до 2026-10-04 — 9%, с
исправлениями окружения — 42%).

## Гейт шага

Ни один шаг не считается готовым, пока не зелёные `typecheck` и `test` затронутых
пакетов; где менялась сборка/UI — плюс `build`. Планы в `docs/plans/` написаны
именно так: шаг → изменения → тесты → критерии. Если делаешь фичу по такому
плану, отмечай прогресс в его чек-листе.

## Коммиты

Use Conventional Commits with a scope and an **English description**:
`feat(agent): support Android installation with Termux`,
`fix(ui): correct the collapse icon`, `docs(console): record progress`.
Keep one coherent change per commit and include its knowledge-base updates.

Ветка по умолчанию — `main`, работа ведётся прямо в ней. Коммит и push делаются
**только по просьбе пользователя**.

Перед анализом или разработкой рабочая копия сверяется с origin: сначала
`git status --short --branch`, затем `git fetch origin`. Чистую `main`, которая
только отстаёт, агент обновляет командой `git pull --ff-only origin main`. Dirty
worktree, разошедшиеся истории и другая текущая ветка — причины остановиться и
запросить решение, а не делать reset, checkout или переносить чужие изменения.
До обновления разрешён read-only анализ `origin/main`, если в результате явно
сказано, что checkout устарел.

## Чего не делать

- Не поднимать dev-сервер на :8787 в фоне — это порт пользователя.
- Не переписывать `apps/desktop` «заодно»: он поддерживается как есть.
- Не хардкодить URL-пути на клиенте — только через `REST` из `@voicechat/shared`.
- Не добавлять WS-сообщение мимо `CLIENT_MESSAGE_TYPES`/`SERVER_MESSAGE_TYPES`.
- Не трогать `AUTODISCOVER`-гейт в `apps/server/src/config.ts` (см. `stt-tts.md`).

## Гейт нельзя объявлять зелёным по выводу команды

Проверять надо **код возврата**, а не наличие строк в выводе. Формулировка вида

```bash
npm run typecheck 2>&1 | grep -E "error TS" | head -3; echo "typecheck ok"
```

печатает «ok» всегда: `echo` выполняется независимо от результата, а `grep` в
конвейере ещё и подменяет код возврата. Так `apps/browser-runner` пять кругов
подряд не проходил typecheck (`document` в замыкании `page.evaluate` — у пакета
нет библиотеки DOM), а отчёты говорили «гейт зелёный». На поведение это не
влияло: ошибка была в тестовом файле, а раннер запускается через `tsx`, который
не типизирует. Но дыра пропустила бы и настоящую ошибку.

Use `npm run gate` before PR: it selects complete application suites from the
branch diff and stops on failure. `gate:fast` uses the working-tree diff;
`gate:app -- core` selects an explicit Core-owned application. External owners
run their internal gates in their own repositories. `gate:all` performs full
Core typecheck/tests, artifact verification and retained functional consumer
integration exactly once. Route budgets run separately in `gate:performance`;
`gate:release` requires Core, performance and owner-maintained system acceptance. It builds no extracted UI source.

Владельцы путей, зависимости сборки, runtime и контрактные наборы раздельно заданы
в `packages/shared/src/applicationCatalog.ts`. Внутренние изменения отделённого
приложения не втягивают все тесты ядра. Публичные контракты добавляют адресные мосты,
библиотеки — потребителей по графу. Lock diff проверяется с обеих сторон по npm-дереву;
неизвестный пакет, root-конфиг или неразрешимый diff включает `gate:all`.
Every cross-owner workspace dependency declared by a package must also name the
owning application in that catalog entry's `buildDependencies`; the catalog test
derives this requirement from `package-lock.json` and fails before any build when
the graph is incomplete. The legacy `scripts/affected-check.mjs` package graph is
validated separately against every workspace manifest, so the same dependency
must also be present in its `PACKAGES[].dependsOn` list while that compatibility
entry point remains in the repository.
`--dry-run` выводит выбор без запуска. Для старых CI-команд `npm run affected-check`
теперь является именем нового планировщика; старый JS-граф оставлен для общей
embedded-композиции и сравнительных тестов. Сохранённые пользовательские команды
не переписываются.

Core E2E runs against pinned owner-built UI assets. Product fixture-host/internal
UI tests belong to the UI owner. Known E2E edits select the full named suite;
performance budgets retain real Web/Desktop measurement. Reviewed standalone
tooling selects the full root tooling suite; unknown/gate/build/deploy changes
remain full checks. Contract consumers typecheck once and retain the union of
all declared contract tests. Empty or missing contract suites fail before execution.
The reviewed standalone tooling allowlist includes the restore-drill and backup
retention utilities and their adjacent tests; changing their planner or root npm
command still selects the full fallback.

Only reviewed functional browser suites run in up to two isolated workers.
Performance/resource measurements, native Electron input and unknown future suites
stay serial. `VC_E2E_WORKERS=1` forces serial execution. `gate:audit` records 20
representative plans; `gate:audit -- --run <id>` measures the actual commands.
This benchmark does not replace the mandatory real-diff gate.
