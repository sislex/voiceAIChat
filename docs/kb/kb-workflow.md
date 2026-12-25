---
title: Как устроена и ведётся база знаний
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
areas:                        # пути/каталоги, за которыми следит проверка свежести
  - packages/shared/src/protocol.ts
  - apps/server/src/ws.ts
---
```

Verification lives outside topic front matter. The one-time `node scripts/kb.mjs migrate`
imports the old fields into sibling `reviews/<filename>/baseline.json` files.
After checking the implementation, run `node scripts/kb.mjs touch <topic>`.
Each invocation writes a new UUID-named JSON record with the local date and HEAD.
Commit this record alongside the source and contribution. Do not edit older records.

The CLI checks area commits outside the histories covered by the recorded SHAs.
A commit that also updates the topic or its review records is excluded. Thus two
branches can independently review the same topic and a later code-only change
still makes it stale. With no usable SHA the latest recorded date is a fallback
that cannot distinguish changes made on the same day. Strict mode fails on stale
topics, missing package instructions or broken links.

## Правила ведения

- **Факты, а не планы.** В KB пишется то, что верно в коде сейчас. Намерения — в
  `docs/plans/`, ход работы — в журнале.
- Keep a single canonical file per topic. Tasks contribute separate Markdown
  fragments. Coordinate new topics and changes to tracked areas with the integrator.
- **Не дублируй код.** Вместо перечисления полей — ссылка на файл-источник
  (`packages/shared/src/protocol.ts`). Дублирование гарантированно разъедется.
- Start each fragment with a specific Markdown heading. Use paths relative to
  the target topic for links. Commit contributions, reviews and journal entries
  with the implementation. Keep the generated README out of Git.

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

For a local task, use the fragment workflow below. In a CI run the model reports
gaps to the KB update step instead of writing them directly. In its final response
it supplies the question and verified answer in ```` ```kb-gaps ```` (формат —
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

- For file topics the writable prompt requests fragments, review records and a
  journal entry in the KB worktree. The generated index stays local.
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

1. Run `npm run kb:context -- "<query>"` before research and `npm run kb:impact`
   after changing code. Verify the affected behavior against the source.
2. Run `npm run kb:fragment -- protocol` or name a nested topic such as
   `features/ci-runner`. Fill the printed file with Markdown, starting with
   `## A specific heading`. Alternatively pass the text as the second argument.
   The path is `<topic directory>/fragments/<filename>/<date>-<uuid>.md`.
   Never append to the shared topic in a task.
3. After reviewing the source, run `node scripts/kb.mjs touch protocol`,
   `npm run kb:log -- <slug>` and fill the journal entry. Run `npm run kb:check`.
4. Commit the new files with the task. Search, context, prepared search documents
   and the Core file adapter read fragments under the original topic ID.

`npm install` (prepare), `npm run kb:index` and `npm run kb:check` generate
the ignored [local index](README.md). Topic discovery reads every pending fragment
before rendering: `packages/kb-tools/kb.mjs` rejects a fragment whose body is empty
or contains only whitespace with `Empty fragment`. Because `npm ci` runs the root
`prepare` script, such a pending fragment also makes installation exit nonzero; fill
or remove the fragment before retrying. A gate with `GATE_REPOSITORY_ROOT` set
to the checkout preserves an existing README and renders in memory.

## Resuming legacy review migration

`node scripts/kb.mjs migrate` is safe to rerun after an interrupted import. The CLI
compares the legacy `updated`, `checked` and `verified` values with every persisted
review for that topic. An exact match only removes those fields from front matter and
does not create another JSON file. If the values differ while `baseline.json` already
exists, the CLI writes a UUID-named review and leaves the baseline unchanged. The
resumption and differing-review cases are covered in `packages/kb-tools/cli.test.mjs`.

Only the integrator or a scheduled job runs `npm run kb:fold` on the merged tree.
It appends fragments in filename order, removes the consumed files and leaves
review history intact. Run `npm run kb:check` before and after folding, inspect
the diff and commit topic changes and fragment deletions together.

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

## Concurrent contributions

Fragment, review and journal filenames include independent UUIDs, even for
the same task slug on the same machine. A fold never changes a pending file
on another branch. The following recovery notes concern legacy branches.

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

For a legacy index conflict keep the README untracked and run `npm run kb:index`.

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
       "kb:fragment": "sislexa-kb fragment",
       "kb:fold": "sislexa-kb fold",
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
4. Create a topic, for example `docs/kb/architecture.md`, with `title`
   and an `areas` list in YAML frontmatter (see above). Add these
   exact instructions to root `AGENTS.md`:

   ```text
   Before code research, run npm run kb:context -- "<task>" and read the returned topics.
   Use npm run kb:fragment -- <topic> and fill the new file. Only integrators run kb:fold.
   After behavior or KB changes, run npm run kb:touch -- <topic>, npm run kb:log -- <slug>, and npm run kb:index.
   Do not hand-edit docs/kb/README.md; it is generated.
   Run npm run kb:check -- --strict before completing the task.
   ```

5. Run `npm run kb:touch -- architecture`, `npm run kb:index`,
   `npm run kb:check -- --strict`, `npm run kb:prepare`,
   `npm run kb:verify-prepared`, and `npm run kb:context -- architecture`.
   Ignore both generated indexes in Git. Commit fragments, reviews and logs. `impact`
   compares against `origin/main` where available and always includes tracked
   and untracked working-tree changes.

Core keeps `scripts/kb.mjs` and `scripts/kb-search.mjs` as compatibility
adapters; its npm commands delegate directly to `packages/kb-tools/cli.mjs`.
