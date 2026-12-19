---
title: Состав релиза из опубликованных выпусков приложений
aliases:
  - auto-releases
updated: 2026-12-19
checked: 16babd8ad
areas:
  - scripts/release-composition.mjs
  - scripts/owner-release-publish.mjs
  - scripts/vendor-store.mjs
  - packages/shared/src/releaseComposition.ts
---

# Состав релиза из опубликованных выпусков приложений

Релиз Core можно собрать из выбранных на странице релизов версий приложений (Make, Web Reader,
Playwright Reader, llm-runner, core-ui, Desktop и других владельцев). Выбранные выпуски
закрепляются в ветке `release/X` тем же способом, каким раньше закрепляли их вручную PR-ом, и
регрессия узнаёт чистую замену закреплений (`scripts/owner-pins.mjs`) — идёт суженный план.
После подтверждённого отказа production-деплоя до переключения сервисов Kanban сохраняет
`deploy.failed_before_switch`; составной релиз можно подготовить повторно с той же версией,
если SHA ветки и история публикаций проходят прежние проверки. Начавшийся health-check
не считается ранним отказом и повтор той же версии не разрешает.

## Опубликованный выпуск

Выпуск приложения — GitHub-релиз `vX.Y.Z` в репозитории владельца. В нём:

- npm-архивы, которые Core закрепляет в `vendor/`, с именем `<пакет>-<версия>-<sha256[:12]>.tgz`;
- манифест `sislexa-release.json` (`packages/shared/src/releaseComposition.ts`):
  репозиторий, версия, **коммит**, пакеты с `sha256`/`integrity`/размером, образы в GHCR
  (тег образа — коммит) и ключи `deploy/tools.lock.json`, которые берут версию и коммит выпуска.

Сервис без npm-архивов (Kanban) выпускается одним образом: `packages` пустой, есть образ и
инструмент `kanban` в `deploy/tools.lock.json`. Пустой выпуск — без пакетов и образов — отклоняется.

Идентичность выпуска — коммит: номер 1.3.1 у Make однажды публиковался дважды с разными байтами.
Поэтому публикация отказывается выпустить уже занятую версию из другого коммита.

## Публикация

`scripts/owner-release-publish.mjs`, токен `GITHUB_TOKEN` с правом создавать релизы:

- `--source <чекаут владельца>` — чистый чекаут на коммите выпуска: `npm run pack:release`,
  образы из `OWNER_IMAGES` (`docker build --target … -t ghcr.io/sislex/<имя>:<коммит>` и `push`),
  затем GitHub-релиз с архивами и манифестом. `--skip-images`, если образы уже опубликованы;
  `--dry-run` печатает манифест, ничего не публикуя.
- репозиторий без `pack:release` (Kanban) публикует только образ: гейт владельца идёт внутри
  `docker build`, архивов нет.
- `--from-core <repository>` — один раз опубликовать то, что уже закреплено в Core, из `vendor/`:
  это ровно те байты, что стоят на проде. Если пакеты репозитория закреплены на разных коммитах,
  выпуск берёт коммит инструмента (`tools.lock`), остальные пакеты в него не входят. Образ входит,
  только если compose закрепил его на том же коммите.

The train passes `--push-log <file>` to the owner publisher. Each successful
`docker push` appends the image repository name before GitHub publication.
This lets the train clean up local tags even if a later push or publication
fails. Cleanup waits for parallel owners and preserves the two newest distinct
images per recorded repository and images used by running containers.
The push log stays local and is separate from the release manifest.

## Archive storage and publication

Pinned archives are no longer committed to Git. Dependency specs and lockfile
entries use the Core GitHub `vendor` release URLs; local `vendor/*.tgz` files are
a verified cache used by pin/provenance tools. `npm run vendor:fetch` restores
referenced bytes. `owner-release-publish --from-core` fetches these archives before
reading them. Composition updates preserve URL references as well as legacy
`file:` specs.

`apply --dir <directory>` changes local pins but does not upload archives unless
`--publish` is explicit. Otherwise run `npm run vendor:publish` as the separate
publication step before consumers install the new pins. Replaced archives are
removed locally only after their last reference disappears. These operations
are implemented in `release-composition.mjs` and `vendor-store.mjs`.

When a verified archive declares `peerDependencies`, composition copies that
map from `package/package.json` into the matching installed package entry in
`package-lock.json`. This keeps Web Reader's exact contracts peer in sync with
the new archive. The [release train](../deploy.md#release-train-execution-c01)
applies the main package and its contracts from the same owner release together.

## Закрепление

### Pin-only bundle gate

`gate:quick -- --base <sha>` recognizes a strictly pin-only diff before the
normal Core planner. Core UI and catalog frontend owner archives use
`scripts/owner-pin-check.mjs`: verified archive checksums, consistent inventory
and lock identities, clean source provenance, exact installed bytes, and the
existing production bundle/API manifest validators. Owner-built assets are
validated as published; Core does not compile the owner's source again.
The check has a 115-second execution limit and fails on missing or invalid
evidence. Archive downloads must be available or prewarmed with `vendor:fetch`.

Source, documentation, root script edits and unrelated lock changes retain
the original quick gate. Image/tool-only pins and packages without a frontend
compatibility adapter also retain that gate; the fast path currently does not
cover those owners. Cold-download timing and registry image acceptance remain
unverified in the restricted delivery environment.

`node --import tsx scripts/release-composition.mjs apply --dir <каталог>` — по подкаталогу на
выпуск с манифестом и архивами. Сначала всё проверяется (байты и хэши, имя, версия и коммит внутри
архива, пакет уже закреплён и из того же репозитория, инструмент и образ есть в Core), потом
переписываются `vendor/*.tgz`, `vendor/owner-artifacts.json`, `vendor/ui-libraries.json`,
`dependency-snapshots.json`, `package.json` всех пакетов, `package-lock.json`,
`deploy/tools.lock.json` и образы в compose. Новый пакет составом релиза не добавляется — это
изменение Core отдельным PR. `current` печатает закреплённые выпуски по репозиториям.

Проверено на истории: закрепление Make 1.3.0 поверх Make 1.3.1 дало те же строки манифестов и
`tools.lock`, что ручной PR #272, а планировщик регрессии — `onlyPins`.

## Historical shared-chat-v1 acceptance pins (2026-10-01)

The versions below record that acceptance baseline, not today's installed
versions or a current selection ban. Current package versions and source
identities are in `package.json`, the artifact manifests and
`deploy/s3-provider-artifacts.json`; compatibility evidence must be updated
with a pin change.


identity 1.4.2, billing 1.2.2 и llm-runner 0.3.5 (с `runner-contracts`) не выбираются на вкладке:
их архивы закреплены приёмкой A07/S3 (`scripts/a07-composition.mjs#requiredSources`,
`deploy/s3-provider-artifacts.json`) на коммитах, которые не совпадают с тегами версий
владельцев, поэтому опубликовать их выпуском нельзя — тег `vX.Y.Z` уже стоит на другом коммите,
а публикация на чужой тег запрещена:

| Владелец | Архив в Core | Тег версии | Расхождение |
| --- | --- | --- | --- |
| identity | `e33958b` | `v1.4.2` → `c7aaebd` | архив новее тега, версия не повышена |
| billing | `41263c7` | `v1.2.2` → `bf811d6` | архив новее тега, версия не повышена |
| llm-runner | `1ccbdeb` | `v0.3.5` → `ad0819a` | коммит архива не лежит ни в одной ветке; образ в compose — 0.3.6 (`849f139`) |

Сделать их выбираемыми можно только вместе с новой приёмкой: владелец выпускает следующую версию
(`owner-release-publish.mjs --source`), Core закрепляет её, а `requiredSources` и S3-манифест
обновляются с новыми свидетельствами A07. Ослаблять проверку A07 ради выбора версии нельзя.
