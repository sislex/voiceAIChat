---
title: Как устроена и ведётся база знаний
updated: 2026-12-17
checked: 31b189c5
areas:
  - scripts/kb.mjs
  - scripts/kb-search.mjs
  - packages/kb-tools
  - scripts/kb-tools-release.mjs
  - AGENTS.md
  - .claude/commands/kb-update.md
  - apps/server/src/kb/codeUpdate.ts
  - apps/server/src/kanban
  - apps/server/src/kanbanBridge
  - apps/server/src/kb/modelDocs.ts
  - packages/shared/src/kbGaps.ts
---

# Как устроена и ведётся база знаний

## Scoped owner-gate diagnostics (SK-115)

The stale-topic rows now use `после проверенного SHA:` before commit details.
The footer retains `после сверки:`. The pinned KB CLI 0.1.1 used `после сверки:`
both inside every commit-based diagnostic row and in the footer; owner/merge
workflows split the stale section at the first occurrence, so the supplied owner
gate lost the topic list instead of reporting the pre-existing stale topics.
The compatibility fix is at the CLI producer: row wording changed while the
workflow parser keeps the footer delimiter. Its regression test feeds real strict
CLI output with three stale topics, including a nested path, through the same
delimiter logic in `packages/kb-tools/cli.test.mjs`; it must retain the complete
topic list while strict failures remain failures. All nine
topics hidden in the affected run were reconciled with their source before the
strict check passed. Strict mode still exits 1 for stale topics, missing package
instructions or broken links.

Core uses `packages/kb-tools/cli.mjs`; the scripts under `scripts/kb*` are
compatibility adapters. The repository-independent configuration defaults and
package glob checks are implemented by `packages/kb-tools/config.mjs`.
Current root instructions require reviewing source before touching topics.
The two missing entry files for Automation Runner and Knowledge are now present;
coverage checks remain enabled. External orchestration belongs to Kanban, so the
historical local merge-runner paths below are not evidence of a Core implementation.

## Зачем

Проект разрабатывают несколько агентов (Claude Code / Codex) на разных машинах.
Без KB каждая сессия начинается с исследования: чтение десятков файлов, поиск
контракта, повторное выяснение того, что уже выяснял кто-то другой. KB переносит
эту стоимость в один дешёвый файл, который читается на старте.

## Уровни (от дешёвого к дорогому)

1. **`AGENTS.md` в корне** — reads on every session, so keep it near 100 lines:
   startup safety, the small Core workspace map, common commands, gate rules and
   links to detailed topics. Repository histories, full command semantics and
   topic catalogs belong in the KB rather than this always-loaded file.
   `CLAUDE.md` — одна строка `@AGENTS.md`, чтобы у Claude Code и Codex был один
   источник и не было расхождений между двумя файлами.
2. **`AGENTS.md` внутри пакета** (`apps/*/AGENTS.md`, `packages/*/AGENTS.md`) — то,
   что нужно только при работе в этом пакете. Рядом лежит `CLAUDE.md` с импортом
   `@AGENTS.md`: Claude Code подхватывает вложенный файл, когда трогает файлы в
   этом каталоге, — то есть контекст платится только при реальной работе там.
3. **`docs/kb/*.md`** — темы. Читаются по указателю из корневого `AGENTS.md`.
4. **`docs/kb/log/*.md`** — журнал сессий: что делали, что выяснили, куда занесли.
   Читать не обязательно; нужен для «почему так вышло» и для передачи между агентами.
5. **`docs/plans/*.md`** — исторические планы фич с чек-листами. Не источник истины
   о текущем состоянии кода: там есть и невыполненные шаги, и устаревшие решения.

## Устройство файла темы

YAML-фронтматтер:

```yaml
---
title: Протокол клиент↔сервер
updated: 2026-07-26          # дата последней сверки с кодом — для человека
checked: 4805be2             # sha HEAD на момент сверки — для проверки
areas:                        # пути/каталоги, за которыми следит проверка свежести
  - packages/shared/src/protocol.ts
  - apps/server/src/ws.ts
---
```

`node scripts/kb.mjs check` строит список коммитов из
`git log <checked>..HEAD -- <areas>`, а затем исключает из него по полному SHA
коммиты, которые одновременно изменили файл именно проверяемой темы. Поэтому
`touch` можно выполнить до общего коммита кода и темы: хотя `checked` указывает
на его родителя, такой коммит не делает тему устаревшей. Последующий коммит в
`areas` без изменения этой темы по-прежнему помечает её устаревшей; изменение
другой темы исключения не даёт. Коммит только с результатом `touch` тоже
безопасен. Реализация находится в `packages/kb-tools/kb.mjs`, сценарии закреплены
в `packages/kb-tools/cli.test.mjs`. Оба поля метаданных ставит `kb.mjs touch`;
фолбэк по датам для отсутствующего или невалидного SHA не изменился.

**Почему sha, а не только дата.** Дата ловит только правки прошлых дней. В этом
репозитории несколько агентов коммитят в один день, и сверка по датам молча
пропускала бы правки, сделанные после неё в тот же день, — то есть самый частый
случай. Дата остаётся фолбэком: если `checked` отсутствует или исчез после rebase
(sha перезаписан), проверка возвращается к сравнению дат и говорит об этом.

Это подсказка, а не запрет: команда всегда выходит с кодом 0 — кроме
`--strict`, где любая проблема даёт код 1 (для CI или pre-commit, если захочется
жёсткости).

## Правила ведения

- **Факты, а не планы.** В KB пишется то, что верно в коде сейчас. Намерения — в
  `docs/plans/`, ход работы — в журнале.
- **Одна тема — один файл.** Новая большая подсистема → новый файл + строка в
  таблице указателей корневого `AGENTS.md`.
- **Не дублируй код.** Вместо перечисления полей — ссылка на файл-источник
  (`packages/shared/src/protocol.ts`). Дублирование гарантированно разъедется.
- **Пиши абзацами по подтемам.** Один растущий список в конце файла — главный
  источник merge-конфликтов у параллельных агентов; разные абзацы правятся мирно.
- After required checks, commit and push completed task changes in the task's
  branch; use a reviewed PR for `main`. Preserve unrelated work in the checkout.
- **Не трогай `docs/kb/README.md` руками** — это производный индекс. В ветке
  разработки его можно не коммитить: merge-ран безусловно перегенерирует файл по
  итоговому дереву после содержательной актуализации БЗ.

## Пробел базы знаний обязан стать записью

Обращение к базе, оставшееся без ответа или с неполным ответом, — это долг, а не
тупик: ответ, найденный потом в коде или полученный по итогам разработки, обязан
попасть в тот раздел, где его искали. Правило не пожелание, а часть директив
модели: текст живёт в `KB_GAP_RULE` (`packages/shared/src/kbGaps.ts`) и уходит в
системный хинт КАЖДОГО хода с инструментами базы (`kbToolHint`) — то есть в чат,
в работу модели CI-рана, в fix-loop и в резюме. Без него база работает в одну
сторону: ход платит за исследование кода, а следующий платит за него снова.

Три ограничения делают запись безопасной. Раздел **дополняется**, а не
дублируется: две статьи об одном — самый дорогой способ испортить базу. Факт
сначала **сверяется с кодом** — источник истины остаётся код, а не то, что модель
запомнила. Неподтверждённое **не записывается вовсе**: незакрытый пробел дешевле
записанной догадки.

Способ записи зависит от того, кто пишет. Руками (чат, локальная сессия) — как в
разделе «Правила ведения» и в `AGENTS.md`: правка темы, `kb.mjs touch`, `kb:log`,
`kb:index`, коммит вместе с кодом. В CI-ране модель в базу не пишет сама:
она называет пробел и найденный ответ блоком ```` ```kb-gaps ```` (формат —
`KB_GAPS_HINT`, разбор — `parseKbGaps`), пробелы копятся за ран в
`ci_run_kb_gaps`, а заносит их встроенный шаг (ниже). Вторым источником пробелов
шаг берёт телеметрию обращений: вопросы со статусом `empty`/`error` видны, даже
если модель про блок забыла. Подробности —
[features/ci-runner.md](features/ci-runner.md).

## Автоведение: обязательная стадия merge-рана

Ручная дисциплина «допиши KB после правки» ломается первой, поэтому запись
встроена в отдельный merge-workflow. После локального построения неизменяемого
merge SHA `MergeRunManager` одновременно запускает обязательный проектный гейт
и `kb_update` в двух изолированных detached worktree одного SHA. Стадия
переиспользует серверный хук из `apps/server/src/ci/modelHooks.ts` и общий
проверенный код промпта и разбора из `apps/server/src/kb/codeUpdate.ts`.

Стадия работает только в своём KB-worktree. Сервер проверяет его корень и
собирает merged diff относительно зафиксированного target ref, поэтому модель
видит тот же снимок, который проверяет параллельный гейт, и не может менять его
файлы. Один ход обновляет два адресата:

- **файловые темы `docs/kb/*.md`** — модель правит их в KB-worktree по правилам
  этого файла, ставит свежесть и добавляет журнал; после ответа менеджер
  перегенерирует индекс и создаёт отдельный дочерний `docs(kb)`-коммит в
  feature, только если дерево действительно изменилось;
- **статьи раздела «Разработка проекта»** (`scope='project'`) — модель возвращает
  их структурированным JSON, а сервер сохраняет через `db.saveKbDocument` только
  после корректного полного ответа. Ответ обязан содержать ровно один объект
  полного контракта; текстовый отчёт вокруг единственного ```` ```json ````-блока
  допустим, а вот второй JSON-кандидат, лишнее поле или один невалидный документ
  отменяют сохранение всего набора. Ненайденный, повреждённый и не отвечающий
  контракту JSON сервер один раз чинит коротким repair-ходом в той же сессии
  модели, без инструментов и без нового бюджета времени; неоднозначный —
  не чинит. Разбор — в [features/ci-runner.md](features/ci-runner.md).

Созданный KB-коммит проверяется ещё раз: если он трогает только `docs/**` (без
`generated|dist|build`), `.github/**` или корневые `*.md`, менеджер ограничивается
сокращённым `kb.mjs check`; правка любого другого пути заставляет его повторить
полный проектный гейт (подробности — [features/merge-runner.md](features/merge-runner.md)).

Кроме дифа стадия получает подтверждённые **пробелы базы знаний** (см. выше).
Пустой diff без таких пробелов завершается успешно без вызова модели. Если пробелы
есть, они должны стать правкой соответствующего раздела даже при пустом diff.
Число выбранных статей и длина переданного текста ограничены.

Обновление обязательно: ошибка проверки корня, сбора diff, вызова модели, разбора
ответа или сохранения данных останавливает merge без push; параллельный гейт к
этому моменту мог уже завершиться, но его успех сам по себе публикацию не разрешает. При таймауте
сервер отменяет CLI и проверяет `docs/kb`: если валидные файловые темы уже
изменены, merge может продолжиться с явным результатом стадии, но проектные статьи
без финального JSON не сохраняются; без файловых изменений таймаут остаётся
ошибкой. Development CI больше не создаёт шаг `kb_update`; строка builtin-команды
остаётся в справочнике только для истории и совместимости.

Ручной фолбэк — операция «Исследовать проект» в режиме «по изменениям с коммита
`<sha>`» (тот же промпт, но файлы репозитория не правятся: рабочая копия проекта
общая). Исполнение описано в
[features/merge-runner.md](features/merge-runner.md).

## Как обновлять

Core gates set `GATE_REPOSITORY_ROOT` for child processes. In that checkout,
`npm run kb:index` and the index step of `npm run kb` render in memory and leave
the working file and Git staging area untouched. Temporary repositories with a
different root still write their own indexes. Run `npm run kb:index` outside
the gate to persist the generated README.

The development workflow also runs `kb:index` in the parent shell after
`gate:task`; because that invocation is outside the child gate environment, it
writes the generated README. Before starting, the workflow rejects an already
dirty `docs/kb/README.md` with exit code 69. Its `EXIT` trap restores the file
only when the generated change has porcelain status ` M docs/kb/README.md`, so
staged index changes and unrelated user work are not replaced.

```bash
npm run kb            # = kb:check + kb:index
npm run kb:check      # что устарело + пакеты без AGENTS.md + битые ссылки
npm run kb:index      # перегенерировать docs/kb/README.md
npm run kb:log -- <slug>   # новая запись журнала (дата+машина+slug в имени файла)
node scripts/kb.mjs touch protocol   # поставить сегодняшнюю дату в updated
```

## Reconciliation after repository extraction

The CLI implementation is `packages/kb-tools/kb.mjs`; `scripts/kb.mjs` is a
compatibility entry point. Strict mode fails for stale topics, missing package
`AGENTS.md` files and broken relative Markdown links. Freshness uses commits
in `checked..HEAD` touching `areas`, excluding commits that also modify the
same topic file. When `checked` is unavailable, it falls back to commit dates.
`touch` records the current HEAD, so it can run before a combined code/topic
commit without making that commit invalidate its own topic.

This same-commit exclusion was added in KB CLI 0.1.1. The pinned 0.1.0 implementation collected every `areas` commit in `checked..HEAD`, including a commit that changed the topic itself; a topic reconciled in the same commit could therefore still appear stale. For a repository that remains on 0.1.0, verify the committed code first, then run `touch` and commit that metadata-only documentation change separately. Do not apply that workaround to the current in-tree CLI, which already excludes the topic's own commits.

Compare each topic with its tracked implementation before touching it. For moved
code, verify the current consumer port and replace deleted area paths with the
actual Core contract/adapter. Preserve owner implementation notes until the owner
KB covers them, but identify historical paths explicitly. Avoid self-referential
`docs/kb` areas: track runtime configuration such as `docs/kb/modules.md` and the
indexing implementation instead. Keep a per-topic evidence map in the session log,
regenerate the index and rerun strict mode after commits, because documentation
under another topic's area can invalidate that topic too.

Kanban owns `MergeRunManager` and its model hooks. The Core copies of
`apps/server/src/ci/modelHooks.ts` and `merge/` no longer exist; Core retains
`kb/codeUpdate.ts`, `kb/modelDocs.ts` and its RPC boundary. Manager references in
the merge-workflow section above refer to the extracted Kanban owner.

## Portable stand directories

Both CLI topic discovery (`packages/kb-tools/kb.mjs`) and lexical search/index
preparation (`packages/kb-tools/search.mjs`) skip entries named `.stand`. The
check happens at every recursive directory entry, before descending, so it also
covers a `.stand` below a custom KB root rather than only Core's root directory.
Local owner clones therefore cannot contribute duplicate topics or lexical chunks.
The exclusion does not bypass checked-SHA freshness, package instructions or link
validation for actual topics outside that subtree.

A stand change can touch several topics through shared planner, config and CLI
areas even when its main instructions live in `deploy.md`. Review and reconcile
every affected topic, not only the deployment guide; record the checked source
paths in the session log before regenerating the index.

## Почему нет merge-конфликтов

- Журнал: имя файла — `<дата>-<машина>-<slug>.md`, машина берётся из `hostname`.
  Два агента физически не могут писать в один файл.
- Индекс: конфликт снимается автоматически независимо от остальных путей, а файл
  безусловно перегенерируется merge-раном после итоговой актуализации БЗ.
- Темы: агенты обычно работают в разных подсистемах → правят разные файлы.
  Совпало — конфликтуют максимум строки `updated:`/`checked:`; разрешаются
  повторным `kb.mjs touch` после мержа.
- Пакетные `AGENTS.md`: локальны для пакета, то есть для одной задачи.

## Конфликт в тематическом файле: не `checkout --ours`

`git checkout --ours <файл>` и `--theirs` берут **весь** файл из соответствующей
стороны, а не только конфликтный участок. На файле, где не сошлась одна строка
`checked:` во фронтматтере, это молча выбрасывает всё, что вторая сторона
добавила в остальной текст. Так однажды из `testing-operations.md` пропали 18
строк, которые в тот же день занесла параллельная сессия на другой машине —
включая её собственную находку про `mkdtempSync`.

Правильно — снять маркеры руками (`<<<<<<<`, `=======`, `>>>>>>>`), оставив нужную
строку и **сохранив оба набора абзацев**. Проверка после мержа:
`git diff origin/main HEAD -- docs/kb | grep '^-' | grep -v '^-checked:'` — всё, что
здесь показано как удаление, должно быть удалением осознанным.

Исключение — генерируемый `docs/kb/README.md`: его конфликт разрешать руками не
нужно, берётся любая версия и прогоняется `npm run kb:index`.

## Подключение в репозитории модуля

The release owner builds the dependency-free CLI in Core with
`npm run pack:kb-tools -- artifacts/kb-tools`. This produces
`sislexa-kb-tools-0.1.1.tgz` and `integrity.json` (commit, SHA-256 and npm
integrity). Publishing the archive is a separate operator action. The package
is independently packed, outside Core's application workspaces.

Version 0.1.1 (2026-10-30) treats a topic updated in the same commit as the
code it describes as fresh, so `check --strict` no longer fails right after
such a commit. Module repositories pin 0.1.1.

1. Copy the reviewed release archive to the module's
   `vendor/sislexa-kb-tools-0.1.1.tgz`, verify its SHA-256 against the release
   integrity manifest, and commit the archive with the dependency pin.
2. Add this dev dependency and these scripts to the module's `package.json`:

   ```json
   {
     "devDependencies": {
       "@sislexa/kb-tools": "file:vendor/sislexa-kb-tools-0.1.1.tgz"
     },
     "scripts": {
       "kb": "sislexa-kb",
       "kb:check": "sislexa-kb check",
       "kb:index": "sislexa-kb index",
       "kb:log": "sislexa-kb log",
       "kb:touch": "sislexa-kb touch",
       "kb:prepare": "sislexa-kb prepare",
       "kb:verify-prepared": "sislexa-kb verify",
       "kb:search": "sislexa-kb search",
       "kb:context": "sislexa-kb context",
       "kb:impact": "sislexa-kb impact"
     }
   }
   ```

   Run `npm install` in the consumer to update its lockfile, then commit both
   manifests. The CLI requires Node.js 20+ and has no runtime dependencies.
3. Create `kb.config.json` at the module repository root:

   ```json
   {
     "kbDir": "docs/kb",
     "packageGlobs": [],
     "indexTitle": "Module knowledge base",
     "logDir": "docs/kb/log",
     "indexPath": "docs/kb/README.md",
     "generatedIndexPath": "generated/kb"
   }
   ```

   All paths are repository-relative. `indexPath` names the generated Markdown
   index; `generatedIndexPath` names the replaceable prepared JSON directory.
   Keep the latter separate from source files. `packageGlobs` accepts directory
   patterns such as `packages/*` and `modules/**`; matching directories with
   `package.json` require `AGENTS.md`. An empty list disables package coverage.
   Root `AGENTS.md` and `CLAUDE.md` are checked only when present. The log and
   generated index are excluded from topics and search. Without config, Core
   retains its paths, package patterns and index title. With only `kbDir`
   configured, logDir and indexPath default beneath that directory.
4. Create a topic, for example `docs/kb/architecture.md`, with `title`,
   `updated` and an `areas` list in YAML frontmatter (see above). Add these
   exact instructions to root `AGENTS.md`:

   ```text
   Before code research, run npm run kb:context -- "<task>" and read the returned topics.
   If code research fills a KB gap, update the existing relevant topic.
   After behavior or KB changes, run npm run kb:touch -- <topic>, npm run kb:log -- <slug>, and npm run kb:index.
   Do not hand-edit docs/kb/README.md; it is generated.
   Run npm run kb:check -- --strict before completing the task.
   ```

5. Run `npm run kb:touch -- architecture`, `npm run kb:index`,
   `npm run kb:check -- --strict`, `npm run kb:prepare`,
   `npm run kb:verify-prepared`, and `npm run kb:context -- architecture`.
   Ignore `generated/kb/` in Git; commit topics and journal entries. `impact`
   compares against `origin/main` where available and always includes tracked
   and untracked working-tree changes.

Core keeps `scripts/kb.mjs` and `scripts/kb-search.mjs` as compatibility
adapters; its npm commands delegate directly to `packages/kb-tools/cli.mjs`.
