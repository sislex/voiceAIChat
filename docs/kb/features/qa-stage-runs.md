---
title: Раны QA-этапов: отдельные сущности и вкладки карточки
updated: 2026-12-25
checked: bb06900b7

areas:
  - packages/shared/src/qa.ts
  - packages/shared/src/qa.test.ts
  - apps/server/src/db/schema.ts
  - apps/server/src/db/database.ts
  - apps/server/src/db/database.qa.test.ts
  - apps/server/src/db/repos/ci.ts
  - apps/server/src/kanban
  - apps/server/src/kanbanBridge
  - apps/server/src/db/repos/qa.ts
  - apps/server/src/server.ts
---

# Раны QA-этапов: отдельные сущности и вкладки карточки

## Current Core boundary

Core retains `QaRunStage` contracts and the QA tables; `db/repos/qa.ts` no
longer implements stage-run persistence methods. The `qaStage` bridge event
carries project/task/stage, including `manual_qa`; Core relays it through
`subscribeQaStages`. Stage writes, execution and the specialized Component QA /
Integration Tests managers belong to Kanban.

The [ownership map](../projects.md#kanban-implementation-ownership) explains
extracted paths in the retained detailed sections below. Manager and UI paths
are owner migration references, not local Core implementations.

## Панели этапов живут на событиях, а не на опросе (2026-09-06)

Панели Component QA, интеграционных тестов и Automated QA держали `usePolling` на
1,5–2 секунды всё время, пока ран активен: один открытый таск на проде давал десятки
запросов `…/qa/integration` в минуту. Теперь сервер шлёт адресный кадр
`qa.stage.updated {projectId, taskId, stage}` (`BoardHub.emitQaStage`, отправка в
`session.ts` под тем же гейтом видимости доски, что у `task.repositories.updated`), а
панель по нему перечитывает свой снимок — тем же приёмом, что вкладка подготовки с
`preparation.run.updated`.

Эмиты стоят там же, где уже стоял `boardChanged`: старт, отмена, завершение и ответ в
`routes/qa.ts` плюс переходы внутри раннеров (`ci/integrationTests.ts`,
`ci/componentQa.ts` — оба раннера файла). Клиентскую часть держит хук
`packages/ui/src/components/qa/useQaStageUpdates.ts`: фильтр по задаче и этапу,
дебаунс 400 мс на серию событий, полная сверка по `onReconnect` и запасной опрос
**только** когда моста доски нет вовсе (desktop-сборка без WS).


## Что это и чем отличается от соседних ранов

Три пост-development стадии workflow — «Component QA», «Создание интеграционных
тестов» и «Automated QA» — получили собственную сущность рана: таблицу
`qa_stage_runs`, типы в `packages/shared/src/qa.ts`, REST-набор в
`apps/server/src/routes/qa.ts` и панель `QaStageRunPanel` с отдельной вкладкой
карточки. Это ещё одна независимая линия ранов рядом с development (`ci_runs`),
подготовкой задачи (`task_preparation_runs`), подготовкой ручного QA
(`qa_preparation_runs`), автоматизированным Component QA (`component_qa_runs`),
ручными `qa_sessions` и merge-раном: общих таблиц, маршрутов и панелей у них
нет, а история выбирается по discriminator `stage`.

С появлением `integration_test_runs` эта сущность обслуживает исполнение только
одной стадии — `automated_qa`; для `component_qa` и `integration_tests` есть
специализированные таблицы и панели, а `qa_stage_runs` остаётся у них лишь
исторической записью, влияющей на видимость вкладок.

Важно не спутать `qa_stage_runs` с уже существующими `component_qa_runs`
(см. [manual-qa.md](manual-qa.md)) — это разные таблицы и разные API. Более
того, вкладка «Component QA» в карточке по-прежнему монтирует старую
`ComponentQaPanel` поверх `component_qa_runs`; `QaStageRunPanel` монтируется
только на вкладках «Интеграционные тесты» и «Automated QA». Записи
`qa_stage_runs` со `stage='component_qa'` создаются лишь через REST или в
тестах, но на видимость вкладки и автовыбор влияют.

## Исполнение Automated QA

Всё в этом разделе относится к `qa_stage_runs`. Стадия `integration_tests` из
этой границы вышла: у неё появились собственная таблица и runner — см.
«Предметный контур Integration Tests» ниже. Для `component_qa` используется специализированный `component_qa_runs`, а
`automated_qa` исполняет `createAutomatedQaRunner` поверх общего `CommandExecutor`.

`startQaStageRun` inserts a `running` attempt with `current_step='starting'`;
`markAutomatedQaRunning` advances it to `tests` from either `queued` or `running`.
The Automated QA runner then uses
`projects.automated_qa_command` (дефолт `npm test`), pushed development-workspace
и его машину. Команда исполняется с `CI=1` и общим 30-минутным бюджетом; stdout
потоково дописывается в `qa_stage_runs.log_json`. Exit code 0 завершает gate и
переводит задачу в `manual_qa`, ненулевой код, timeout или потеря исполнителя
сохраняют понятную ошибку. Активный Automated QA после рестарта возвращается в
`queued` и перезапускается с тем же id и сохранённым логом.

### Набор сценариев, а не один (круг 20)

У проекта был **ровно один** сценарий Playwright-режима — то есть один браузерный
тест на проект. Это и было потолком задачи «много автотестов»: механизм записи,
проверки и вердикта доведён, а положить второй тест некуда.

- `projects.automatedQaScenarios` — список; у сценария появилось имя.
- Хранение осталось в том же столбце `automated_qa_scenario_json`, а чтение
  (`parseAutomatedQaScenarios`) принимает **обе формы** — список и одиночный
  объект: иначе миграция потеряла бы уже записанное.
- Этап идёт по всем сценариям и объединяет результат. **Первый провалившийся
  останавливает набор** — дальше идти незачем; какой именно упал, видно и в
  итоге («Сценарий «Вход» провален на шаге …»), и в названии каждого шага
  (`Вход: Логин`).
- **Бюджет делится на оставшиеся сценарии**, иначе один длинный съедал бы весь.
- Пустой набор — `infrastructure`, а не дефект реализации: проверять нечего.
- Запись из Reader **добавляется в набор или заменяет одноимённый** сценарий:
  затирать чужие тесты записью одного — не то, чего ждёт человек.

### Сквозная проверка серверного пути (круг 22)

`npm run qa-stage:check -- <файл>` поднимает **настоящий**
`createAutomatedQaScenarioRunner` поверх настоящего `BrowserRunnerClient` и
прогоняет набор сценариев по живому сайту. До круга 22 этот путь — тот самый,
что работает на проде, — знали только тесты с подставными объектами: проверки
били либо в раннер напрямую (`reader:probe`), либо в исполнитель шага с моками.

Проверены все три исхода: успех (код 0), провал шага (код 1, снимок снят в
момент падения, остальные шаги `skipped`) и блокировка (стартовый адрес не
открылся, снимка нет). Требует поднятого локального раннера.

Живая проверка сразу дала находку: недостижимый домен отдавал
`ERR_BLOCKED_BY_CLIENT` — как будто адрес запрещён нашей политикой, хотя он
просто не резолвится. Перехватчик теперь различает: сбой DNS → `namenotresolved`
(браузер показывает `ERR_NAME_NOT_RESOLVED`), запрет политики → `blockedbyclient`.
Держит `apps/browser-runner/src/routeGuard.test.ts`.

### Разовый прогон набора по требованию (круг 24)

`POST /api/projects/:id/automated-qa/check` (кнопка «Прогнать набор сейчас» в
настройках) прогоняет сценарии проекта **тем же исполнителем**, что и этап, но
без рана, воркспейса и задачи на доске. До круга 24 записанный сценарий можно
было проверить только задачей: записал — и жди следующего рана, чтобы узнать,
работает ли он вообще.

Решения:

- **Ответ синхронный, с жёстким бюджетом 90 с.** Это явное действие человека,
  который ждёт результат; заводить ради него сущность рана значило бы удлинить
  путь «записал → проверил → поправил» ровно там, где он должен быть коротким.
- **Первый провалившийся сценарий останавливает проверку** — как и в этапе.
- **Без браузерного раннера роут отвечает 501**, а кнопка не показывается вовсе:
  UI не предлагает того, чего сервер не умеет.
- Итог по каждому сценарию: пройден / провален с названием шага / заблокирован с
  причиной, плюс длительность.

### Сценарии набора независимы (проверено в круге 23)

**Каждый сценарий стартует с чистым браузером.** Перед прогоном раннер гасит
сессию и поднимает её заново, а `stop` удаляет каталог профиля — значит cookie,
`localStorage` и `sessionStorage` между сценариями **не переносятся**.

Проверено измерением, а не чтением кода: первый сценарий кладёт метку в
`localStorage`, второй печатает её значение на странице и ждёт текст
`МЕТКА:null` — оба шага проходят, то есть второй метки не нашёл.

Это осознанный выбор: набор, где второй тест зависит от состояния первого,
ломается от перестановки и от падения предыдущего. Следствие, о котором надо
знать: **сценарий «вход» не логинит остальные** — каждому, кому нужна
авторизация, придётся выполнить её самому. Тестовые учётки проекта для этого и
существуют.

### Дисциплина набора (круг 21)

Набор принёс свои беды, и все — из-за необязательного имени.

- **Имя в наборе не украшение.** По нему сценарии различают вердикт, лог,
  переключатель настроек и сохранение записи. Сохранение искало одноимённый по
  `(name ?? '') === (name ?? '')` — у двух безымянных это совпадает, и второй
  молча заменял первый: записал два теста, остался один. `placeScenario`
  заменяет только по **непустому** имени, безымянный всегда добавляется и
  получает имя по порядку.
- **Пустой сценарий блокирует весь этап** (`startUrl` пуст → раннер считает его
  ненастроенным). Поэтому «Добавить сценарий» держит новый **черновиком** и
  кладёт в проект, только когда у него появляется адрес.
- **`scenarioSetProblems`** проверяет набор целиком: дубли имён, безымянные при
  нескольких сценариях, пустые адреса и сценарии без шагов. Поштучная
  `scenarioProblems` этого не видит — такие беды заметны только вместе.

### Два режима этапа

`projects.automated_qa_mode` выбирает исполнение:

- **`command`** (по умолчанию) — историческое поведение: `automated_qa_command`
  в pushed-воркспейсе задачи.
- **`playwright`** — сценарий из `projects.automated_qa_scenario_json` в
  изолированном Chromium раннера (`createAutomatedQaScenarioRunner`,
  `apps/server/src/ci/automatedQaScenario.ts`). Шаги описаны в словаре
  `PreviewAction` — том же, которым модель управляет Playwright Reader, поэтому
  записанный ею сценарий воспроизводится без перевода. Каждый шаг может требовать
  `expectText`/`expectAbsentText`: после действия читается текст страницы. Первый
  провалившийся шаг останавливает прогон, остальные помечаются `skipped`.

Сценарий живёт в настройках проекта, но **каждый ран фиксирует его снимок** в
`qa_stage_runs.scenario_json` (круг 8): настройку владелец правит, а ран обязан
помнить, что прогонял именно он — иначе прошлая попытка начинает врать о себе.
Отсюда разделение действий:

- «Запустить» берёт **текущую** настройку проекта;
- «Повторить тот же сценарий» (`retryQaStageRun`) переносит **снимок** упавшего
  рана — повтор обязан воспроизводить падение, а не проверять новую редакцию.

Исполнитель тоже читает снимок рана; фолбэк на настройку проекта оставлен для
ранов, заведённых до появления колонки. Шаги с неизвестным действием
отбрасываются при записи (`normalizeAutomatedQaScenario`), иначе раннер падал бы
на середине.

### Вердикт этапа

Оба режима заканчиваются `AutomatedQaVerdict` (`packages/shared/src/qa.ts`),
который кладётся в `result_json` **и на успехе, и на провале** — раньше при
провале `result_json` оставался `NULL`, и об удачном прогоне было известно
больше, чем о неудачном. В вердикте: режим, итог, команда или стартовый адрес,
код выхода, длительность, хвост вывода, шаги сценария и ссылка на снимок.

`classification` разделяет вину: `implementation_defect` возвращает задачу в
разработку, `infrastructure` (недоступный воркспейс, таймаут, отключившийся
исполнитель, ненастроенный Chromium) только останавливает автопроход событием
`autopilot.stopped` с `blockedBy: 'infrastructure'`. До этого разделения любой
сбой заводил «Bug: automated_qa — …» и сжигал цикл `auto_pilot_fix_cycles` —
разработчику прилетала задача за чужой сбой.

`automatedQaRemarks(verdict)` собирает замечания, которые `handleAutoPilotFailure`
кладёт в описание баг-задачи блоком «## Замечания этапа». Без него на доработке
была видна одна строка «команда завершилась с кодом 1».

Снимок экрана снимается в любом исходе Playwright-режима и лежит **файлом** в
`<dataDir>/qa-screenshots/<runId>.png`, а не base64 в `result_json`: строка рана
иначе распухала бы на сотни килобайт с каждой попытки. Отдаёт его
`GET /api/qa/runs/:runId/screenshot` — доступ через ту же cookie-сессию, что у
`/api/qa/attachments/:id`.

### Чтение страницы под проверку (круг 25)

Ожидания шага (`expectText` / `expectAbsentText`) сверяются с текстом страницы,
который `runScenarioStep` читает командой `selector/read`. У раннера предел
чтения по умолчанию — **4000 символов**: он выбран под модель, которой текст
уходит в контекст, и он же ломал проверки. Измерено на собственной странице
(сториз `ci-cicommands--settings-expanded`, 5807 символов): ожидаемый текст стоял
на позиции 4488, шаг пять секунд перечитывал первые 4000 и падал со словами «На
странице нет ожидаемого текста». Дальше этап объявлял дефект реализации и
возвращал задачу разработчику за то, чего тот не ломал.

Поэтому:

- проверки читают страницу с **потолком раннера** (`EXPECT_READ_LIMIT = 20 000`),
  а не с умолчанием; у моделей умолчание осталось прежним;
- усечение сообщается **признаком** `truncated` в `BrowserSelectorResult`, а не
  многоточием в конце текста: по многоточию не отличить обрез от текста, который
  сам им кончается;
- на усечённом чтении шаг больше не утверждает «текста нет», а говорит «текст
  страницы прочитан не целиком (первые N символов)» и советует проверять метку,
  которая видна раньше. Обратная проверка («текста быть не должно») от обрезки не
  страдает: найденное найдено.

**Непроверяемый шаг блокирует прогон, а не проваливает его.** Шаг с невыразимым
действием (`planModelAction` → `unsupported`) и шаг, упёршийся в предел чтения,
помечаются `unverifiable`; `automatedQaScenario` превращает такой исход в
`blocked` — то есть `classification: 'infrastructure'`, без баг-задачи и без
сожжённого цикла `auto_pilot_fix_cycles`. Снимок при этом всё равно снимается:
по нему видно, что было на странице.

### Круг 28: прогон по требованию повзрослел

- **Бюджет общий на прогон, а не на сценарий.** Было 90 с каждому: пять
  сценариев держали человека семь с половиной минут на синхронном ответе.
  Остаток делится между оставшимися (минимум 10 с на сценарий), уложившийся
  быстрее отдаёт остаток следующему.
- **Один прогон на проект.** Второе нажатие или вторая вкладка получают
  `409 check_already_running` вместо второго Chromium на тот же набор.
- **`scenarioIndex` в теле запроса** — прогон одного сценария: отладка записи не
  должна стоить прогона всего набора.
- **Снимок возвращается содержимым** (`AutomatedQaCheckResult.screenshot`,
  data-URL). Файл на диске был недостижим: `GET /api/qa/runs/:id/screenshot`
  требует ран в БД, а у разового прогона рана нет — снимки писались в никуда и
  удалялись сборщиком как осиротевшие.
- Логика вынесена в `ci/automatedQaCheck.ts`: пока она была замыканием внутри
  `buildServer`, ни деление бюджета, ни замок не проверялись ничем.

### Ошибки страницы — по шагам (круг 28)

`AutomatedQaStepResult.pageErrors` — ошибки, появившиеся **на этом шаге**.
Журнал читается после каждого шага с `clear: true`, поэтому каждый вызов отдаёт
только новое; хвост после последнего шага уходит в общий список прогона. Ошибки
шага метятся именем сценария так же, как названия шагов, — иначе один и тот же
текст с меткой и без неё не совпадает, и панель показывает его дважды: под шагом
и в списке «Ошибки вне шагов».

Цена — один дополнительный запрос к раннеру на шаг (локальная операция, без
браузера). Она окупается: за весь прогон было не понять, какое действие сломало
страницу.

### Ошибки страницы в вердикте (круг 27)

`AutomatedQaScenarioOutcome.pageErrors` и `AutomatedQaVerdict.pageErrors` —
ошибки консоли за прогон, читаются `inspect/console level=error` **до** остановки
сессии (после неё журнал взять негде). Проба (`scripts/reader-probe.mjs`) их
собирала с самого начала, а этап — нет: разработчик получал шаг, деталь и снимок,
но не «Uncaught TypeError …», который обычно и есть ответ.

Решения:

- **Провалом сами по себе не считаются.** Страница может ругаться на постороннее
  (сбитая аналитика, расширение), и объявлять из-за этого дефект — тот же ложный
  возврат задачи, от которого ушли в круге 25. Проба, в отличие от этапа, на них
  падает: у неё другая задача — она инструмент разработчика, а не гейт задачи.
- **Повтор схлопывается с кратностью** (`текст (×2)`): одно исключение раннер
  видит дважды — слушателями `console` и `pageerror`. Кратность сохраняется:
  «×12» отличает разовый сбой от цикла.
- В наборе каждая ошибка помечается именем сценария и дублируется в журнал рана.
- Тот же список приходит в разовый прогон набора (`AutomatedQaCheckResult`) —
  поведение проверки и этапа не расходится.

### Грабли, стоившие круга

- **`markAutomatedQaRunning` был мёртвым кодом.** Он обновлял строку
  `WHERE status='queued'`, а `startQaStageRun` вставляет ран сразу как
  `running` — условие не выполнялось никогда, и `current_step` навсегда
  оставался `starting`: панель весь прогон показывала запуск.
- **`appendAutomatedQaLog` перечитывает и переписывает весь журнал** на каждый
  вызов. Раннер поэтому буферизует чанки (4 КБ или 700 мс), а не пишет поштучно:
  у болтливого `npm test` это были тысячи парсингов растущего массива.
- **`progress_json` для этапа не обновлялся ни разу** — полоса в панели стояла на
  нуле. Режим `command` даёт 0/1 → 1/1, режим `playwright` — шаг из общего числа.
- **У Playwright-режима не было бюджета времени** (круг 10): `timeoutMs` уходил
  только в `executor.run` командного режима, и сто шагов по 30 секунд ожидания
  держали ран в `running` почти час. Теперь бюджет общий; шаги за его границей
  помечаются `skipped`, а сам исход — `infrastructure`: недосмотренный сценарий
  ничего не говорит о работоспособности.
- **Отмена не прерывала текущий шаг**: `AbortSignal` проверялся между шагами, а
  HTTP-запрос к раннеру доживал до своего таймаута. Сигнал теперь доходит до
  `BrowserRunnerClient.command`.
- **Стартовый адрес проверяется в редакторе** (`automatedQaStartUrlProblem` в
  shared) теми же правилами, что `validatePublicUrl` раннера: он живёт на
  сервере и в `localhost` с приватными сетями не ходит. Раньше владелец узнавал
  об этом через минуты прогона.
- **Снимки вердикта убираются** (`ci/qaScreenshots.ts`): при старте и раз в сутки
  удаляются осиротевшие (рана уже нет) и старше 30 дней. Каскад БД чистит строку
  рана, но не файл на диске, и каталог рос без предела.

## Хранение

`qa_stage_runs` (`apps/server/src/db/schema.ts`, идемпотентный
`CREATE TABLE IF NOT EXISTS`; существующим карточкам миграция ничего не
досоздаёт) хранит `stage` с CHECK по трём значениям, статус, номер попытки,
инициатора, ветку и commit SHA, снимок LLM, текущий шаг, `progress_json`,
`log_json`, `result_json`, `gate_reasons_json`, ошибку и метки
`created_at/started_at/finished_at`; FK на проект и задачу с `ON DELETE CASCADE`.
Индекс `(task_id, stage, created_at DESC)` обслуживает историю, а partial unique
`(task_id, stage) WHERE status IN ('queued','running','awaiting_input')`
физически запрещает две активные попытки одного этапа у одной задачи.

Статусы — `queued | running | awaiting_input | success | gate_failed | failed |
cancelled | interrupted`. Флаги `canCancel` (активные три) и `canRetry`
(`gate_failed|failed|cancelled|interrupted`) не хранятся, а вычисляются в
`mapQaStageRun` при чтении. Типы `ComponentQaStageRun`, `IntegrationTestsRun`,
`AutomatedQaRun` различаются полем `kind`
(`componentQaRun|integrationTestsRun|automatedQaRun`, таблица `QA_RUN_KIND`),
объединение — `AnyQaStageRun`; список стадий `QA_RUN_STAGES` один и тот же на
сервере, в маршруте и в UI.

## Старт, идемпотентность и граница этапов

`startQaStageRun` (`apps/server/src/db/database.ts`) требует членство в проекте,
существующую задачу типа `task` и совпадение semantic type её текущей колонки с
запрашиваемым этапом — иначе `Этап <stage> нельзя запустить из колонки <...>`.
Это и есть реализованная граница «следующий этап нельзя запускать, пока не
пройден предыдущий»: она выражена положением карточки, отдельного признака
завершённости предыдущего этапа нет. Если активный ран этапа уже есть, метод
возвращает его же — повторный `POST` идемпотентен и нового рана не создаёт.
Номер попытки — `MAX(attempt)+1` в пределах пары `(task_id, stage)`, поэтому
нумерация у каждого этапа своя.

Ветка и SHA берутся из полей задачи `mergeSourceBranch`/`mergeSourceSha` (пустая
строка, если их нет), а не из CI-workspace, как у `component_qa_runs`. Прав
уровня QA старт не требует: проверяется только `isProjectMember`, тогда как
`startComponentQaRun` требует `canQa`.

`cancelQaStageRun` переводит активный ран в `cancelled` с текстом ошибки «Ран
отменён пользователем», для терминального рана просто возвращает его без
изменений. `retryQaStageRun` не воскрешает попытку, а вызывает
`startQaStageRun` для того же этапа — то есть создаёт следующую попытку и
подчиняется той же проверке колонки; для рана без `canRetry` бросает «Повтор
этого рана недоступен».

## Гейт и перенос карточки

`completeQaStageRun(userId, runId, result)` — единственная точка, где ран
завершается и карточка едет дальше. Для `integration_tests` гейт считает чистая
`canCompleteAutomation(testCases, run.commitSha)` из `packages/shared/src/qa.ts`:
у каждого обязательного автоматизируемого кейса должен быть `automationLink` с
текущим SHA и непустым путём, у каждого обязательного неавтоматизируемого —
непустые `notAutomatedReason` и `alternativeManualVerification`. Кейсы берутся из
переданного `result.testCases`, а не из сохранённых критериев задачи; если
обязательных кейсов в payload нет вовсе, гейт падает с
`missing_required_test_cases`. Для двух других этапов гейт проще: успех — это
`result.gatePassed === true`, иначе причины берутся из `result.gateReasons`,
а при их отсутствии подставляется `quality_gate_failed`.

В отличие от `completeComponentQaRun`, эта ветка не спрашивает
`canTransitionWorkflow`: допустимость перехода задана самой картой стадий.

Непройденный гейт даёт `status='gate_failed'` с сохранёнными причинами и
`current_step='gate'`, колонка не меняется. Пройденный гейт в одной
SQLite-транзакции ставит `success` и вызывает `moveTask` в следующую колонку по
карте `component_qa → integration_tests → automated_qa → manual_qa`, поэтому
состояния «карточка уехала, а рана нет» не возникает; отсутствие целевой
колонки — исключение до записи. Статусы `failed`, `cancelled` и `interrupted`
карточку не двигают.

## Восстановление после рестарта

`failInterruptedQaStageRuns` одним UPDATE закрывает все
`queued|running|awaiting_input` как `interrupted` с ошибкой «Ран прерван
перезапуском сервера» и возвращает список id; `buildServer`
(`apps/server/src/server.ts`) вызывает его рядом с аналогами для
preparation/QA-preparation/Component QA и пишет предупреждение в лог.
`interrupted` входит в `canRetry`, поэтому попытка не остаётся вечно running и
допускает повтор.

## REST

Маршруты регистрирует `registerQaRoutes`. Стадия в пути валидируется по
`QA_RUN_STAGES`, неизвестная даёт 404 `unknown QA stage`.

- `GET /api/projects/:projectId/tasks/:taskId/qa/runs/:stage` — история попыток
  этапа, `attempt DESC` (не член проекта получает пустой массив);
- `GET …/qa/runs/:stage/current` — последняя попытка или 404 `run not found`;
- `POST …/qa/runs/:stage` — идемпотентный старт, 202 с раном;
- `DELETE /api/qa/runs/:runId` — отмена;
- `POST /api/qa/runs/:runId/retry` — 202 со следующей попыткой;
- `POST /api/qa/runs/:runId/answer` — ответ на уточнение (только
  `integration_tests` в `awaiting_input`, пустой ответ отклоняется).

Отдельного маршрута «завершить ран/зачесть гейт» нет. Изменения рана сервер
публикует адресным событием `qa.stage.updated`; панель сверяет `projectId`, `taskId`
и `stage`, после чего перечитывает REST-снимок. Клиентская сторона — опциональные
методы `listStageRuns`, `startStageRun`, `cancelStageRun`, `retryStageRun`,
`answerStageRun` в `RendererQaBridge` (`packages/ui/src/remote/qaBridge.ts`),
реализованные REST-мостом `createQaRest`; без них панель не показывает
соответствующие кнопки.

## Вкладки карточки и панель

`TaskModal` держит вкладки локально. Между «Настройки» и «Ручное QA»
динамически вставляются «Component QA», «Интеграционные тесты», «Automated QA».
Вкладка видима, если по списку `workflowOrder` текущая колонка задачи не раньше
этапа либо по этапу есть сохранённая история ранов. `workflowOrder` — локальная
копия `QA_WORKFLOW` из `packages/shared/src/projects.ts`, объявленная прямо в
`TaskModal`, а не импорт: при правке канонического списка стадий её нужно
менять руками. При открытии карточки один эффект с зависимостью `[task.id]` параллельно
тянет историю всех трёх этапов; если у какого-то есть активная попытка,
активной становится его вкладка. Начальный выбор (`defaultTab`) для карточки в
QA-колонке — вкладка этой колонки, иначе прежнее правило «активный
development/merge → «Лента рана», иначе «Общее»». Поскольку и загрузка истории,
и сброс вкладки завязаны только на `task.id`, realtime-обновление того же таска
ручной выбор не сбрасывает. Индикатора состояния на самих вкладках
(активность/ожидание ответа/ошибка/непройденный гейт) нет — рисуются только
подписи. Общая техническая лента development/merge осталась отдельной вкладкой
«Лента рана».

`QaStageRunPanel` (`packages/ui/src/components/qa/QaStageRunPanel.tsx`) —
диспетчер: описанное ниже поведение относится к её ветке
`GenericQaStageRunPanel`, то есть теперь только к вкладке «Automated QA».
Панель монтируется на вкладку и делает только GET: открытие вкладки ран не запускает.
Панели перечитывают состояние по адресным событиям этапа (серия событий
склеивается за 400 мс), при reconnect и по ручному обновлению. Опрос остаётся
запасным вариантом только для сборок без board-моста. Идентификатор запроса и
порядковый номер отбрасывают запоздалые ответы; время свежести меняется лишь после
успешного актуального чтения, а ошибка обновления сохраняет прежний снимок.
Опциональные контракты встраивания `runId`, `onRunsChange`, `onStateChange` и
`hideHistory` сохранены.

Automated QA показывает шаги по порядку, длительность, ошибки страницы у
соответствующего шага и отдельно ошибки вне шагов, увеличиваемый скриншот в
`Dialog` и изначально свёрнутые логи. Старые неструктурированные результаты
остаются читаемыми. `retryStageRun(runId, scenarioIds?)` передаёт необязательный
выбор через REST и БД в снимок нового рана. Идентификаторы имеют область исходного
рана (`runId:scenario:index`) и записываются в результаты шагов. Сервер принимает
только непустой уникальный набор действительно проваленных сценариев этого
снимка; неизвестные, чужие, успешные и повторяющиеся ID отклоняются до запуска.
Отсутствие аргумента сохраняет полный повтор, а старые раны без явных связей
сценариев предлагают только его. Сохранённый снимок сценариев удерживает режим
Playwright, даже если настройка проекта позднее изменилась.

Component QA одновременно применяет фильтр статуса и регистронезависимый поиск
по названию, показывает ссылку Storybook только при наличии ID истории и базового
URL витрины, а изображения открывает из миниатюр. Integration делит кейсы на
автоматизируемые и исключённые, показывает счётчики и раскрываемые причины
исключения. Ссылка на тест использует hash-маршрут
`/projects/:id/code/:workspaceId`, а query-параметр `file` стоит перед hash.
Рабочая копия должна принадлежать задаче и совпадать с SHA рана; при отсутствии
привязки ссылка не создаётся. `GitPane` безопасно проверяет относительный путь и
открывает файл через `projects:gitFile`.

Во всех панелях едины метаданные, локализованные лозенги, индикатор свежести,
ручное обновление и Markdown-выгрузка. Отчёт включает все сценарии выбранной
попытки независимо от локальных фильтров. Реальный machine ID Component и
Integration берётся из workspace development-рана, Automated сохраняет машину в
вердикте; отсутствующие исторические данные явно помечаются недоступными. На
мобильной ширине ячейки таблиц имеют `data-label`, а строки действий закреплены.
`packages/ui/src/components/qa/qaPanels.browser.test.ts` проверяет четыре панели
в Chromium на ширине 390 px; DOM-тесты дополнительно проверяют axe и просмотр
изображений.

На канбан-карточке (`TaskCard`) для колонок трёх QA-этапов запуск
development-рана скрыт (`developmentAllowed` теперь исключает эти колонки), а
вместо CI-панели показывается блок `task-qa-run-panel` с названием этапа и
кнопкой «Лента рана». Кнопка вызывает обычное `onOpen(task.id)`: карточка
открывается, а нужную вкладку выбирает `defaultTab` по колонке задачи.

## Предметный контур Integration Tests

Исполнение стадии `integration_tests` вынесено из `qa_stage_runs` в отдельную
таблицу `integration_test_runs` со своими маршрутами `…/qa/integration`, своим
runner'ом `apps/server/src/ci/integrationTests.ts` и своей веткой панели.
`qa_stage_runs` остаётся исторической моделью: её записи со
`stage='integration_tests'` продолжают влиять на видимость и автовыбор вкладки,
но панель этой вкладки показывает уже предметное состояние.

**Чего в коде нет.** LLM-этапа стадия не содержит: нового `CiRunMode` не
появилось (`packages/shared/src/ci.ts` — `plan | development`), ран не
запускает модель, не пишет тесты, не коммитит и не пушит. Он предполагает, что
тесты уже лежат в HEAD-коммите development-workspace, и проверяет/прогоняет
именно их.

**Development owns the tests.** `automationHint` in `ci/modelHooks.ts` lists
the readiness cases marked `required && automatable` and requires a test for
each, with an `@testCase <case id>` comment in the same development commit.
The development model already has the task and implementation context; a later
model run would duplicate that work and require another commit and gate. The
runner extracts markers from changed test files using `grep -HoE` and
`parseAutomationMarkers` in `shared/qa.ts`. Missing even one mandatory marker
returns the task for correction; coverage is never invented from the first file.

**Модель и старт.** Ран хранит id успешного development-рана, ветку и SHA его
workspace, номер попытки, статус
(`queued|running|passed|failed|blocked|cancelled|stale|skipped`), id
readiness-рана и `snapshot_version`, снимок тест-кейсов, записанные
`automation_links`, `commands`, лог, классификацию отказа, `failure_reason`,
блокеры, сводку, `stale_reason` и `linked_fix_run_id`; `canCancel`
(queued/running) и `canRetry` (failed/blocked/cancelled/stale) вычисляются при
чтении. `startIntegrationTestRun` требует `canQa` и в одной транзакции
проверяет `semantic_type='integration_tests'`, pushed CI-workspace с
веткой/SHA/машиной/путём (`findLatestPushedCiWorkspace`), успешный
development-ран на этом workspace и успешный `task_preparation_runs` с
`readiness_json`. Нарушения не бросают ошибку, а сохраняются аудируемым
`blocked`-раном с точными причинами (`task_not_in_integration_tests`,
`missing_pushed_development_workspace`, `successful_development_run_not_found`,
`missing_readiness_snapshot`), карточка остаётся на месте. Любой такой отказ
старта сохраняется с `failureClassification='infrastructure'`, а первый блокер —
как `failureReason`; поэтому автопроход останавливается на инфраструктуре, не
создавая bug-задачу и не расходуя fix-cycle. После восстановления предусловий
повторный старт создаёт новую попытку `queued`. Если предусловия целы,
обязательных automatable-кейсов нет, а каждый обязательный
неавтоматизируемый кейс снабжён `notAutomatedReason` и
`alternativeManualVerification`, тем же вызовом создаётся `skipped`-ран и
`moveTask` в той же транзакции переводит карточку в `automated_qa` (после
`canTransitionWorkflow('integration_tests','automated_qa','automation')`) — без
отдельного вызова гейта.

**Устаревание считается до идемпотентности.** Два UPDATE в начале старта
помечают `stale` все нестарые раны задачи с другим `commit_sha`
(`sha_changed`) или другим `snapshot_version` (`snapshot_changed`) — включая
уже завершённые `passed`/`skipped`. Только после этого ищется активный
`queued|running` ран: если он уцелел, метод возвращает его же, и новый не
создаётся; если он был помечен stale — создаётся следующая попытка.
Фонового наблюдателя нет. `integrationTestSemanticVersion` — FNV-1a по
стабильно сериализованным **automatable**-кейсам (id, тексты, `required`,
`testType`), поэтому правка неавтоматизируемого кейса или самих
`automationLinks` версию не меняет.

**Execution.** `integrationTestExecutionContext` resolves the machine, workspace,
test command and base branch through the successful development run. It requires
a queued run, a pushed workspace and matching commit SHAs; otherwise execution
ends as `blocked/infrastructure/workspace_unavailable`. Commands use the shared
`testStages` parser, defaulting to `npm run affected-check`.

The runner reads the full feature diff against `git merge-base origin/<base> HEAD`.
If that fails or returns no paths, it falls back to
`git diff-tree --no-commit-id --name-only -r -m --first-parent HEAD`. An empty
result from both methods blocks execution before marker inspection or dependency
installation. `validateIntegrationTestDiff` selects marker candidates with a
`__tests__|tests?|test|integration` path segment or `*.test.*`/`*.spec.*` filename.
Implementation files are expected in this full feature diff: rejecting them
previously made ordinary features impossible to deliver regardless of test results.

After `git rev-parse HEAD`, `recordIntegrationAutomationLinks` stores the coverage
links. Commands execute sequentially through `ciExecutor` with `CI=1`, sharing a
30-minute budget. The combined log keeps its last 500,000 characters; each command
records its exit code, duration, status and diagnostics. A nonzero exit stops the
remaining commands and produces `failed/implementation_defect/non_zero_exit`.
Timeouts, missing exit codes and executor exceptions are infrastructure blockers.
Cancellation aborts execution without overwriting the status set by the route.
Server startup closes interrupted runs as `blocked/infrastructure/server_restarted`.

**Coverage links.** `@testCase` markers explicitly connect each case to a test
file. Missing mandatory cases produce `blocked/implementation_defect/missing_automation`
with `missing_automation:<testId>` blockers before consulting cached gate results.
The runner never assigns a random test file to uncovered cases.
`recordIntegrationAutomationLinks` updates canonical readiness JSON, the run's
case and link snapshots, and the development workspace SHA. Matching SHAs keep
coverage tied to the tested revision. Diff output is split on actual newlines
so implementation paths cannot become part of a test filename.

**Гейт.** `integrationTestGate(run, currentSha, currentCases)` (чистая функция в
`qa.ts`, причины дедуплицируются) требует статус `passed`/`skipped` без
`staleReason`, совпадение `commitSha` и `snapshotVersion` с текущими, `passed` и
exit 0 у каждой записанной команды, пустой список блокеров и в конце
безусловно добавляет причины существующей `canCompleteAutomation(currentCases,
currentSha)`. `completeIntegrationTestRun` повторяет этот гейт на сервере,
ещё раз сверяет колонку и `canTransitionWorkflow` и только затем двигает
карточку; кнопка UI источником истины не является.
`getIntegrationTestTaskState` считает тот же гейт для **последнего** рана и
отдаёт `launchReasons`/`gateReasons`/`canStart`/`canComplete`; при отсутствии
ранов — `integration_test_run_missing`.

**REST и мост.** `GET …/qa/integration` (404 для не-члена или неизвестной
задачи), `POST …/qa/integration/runs` (идемпотентный старт; 202 для
`queued|running`, 200 для `blocked`/`skipped`; `queued` тут же уходит в
runner), `…/runs/:runId/cancel`, `…/runs/:runId/complete`,
`…/runs/:runId/fix`. Fix доступен для `failed`/`blocked`, запускает один
development-ран через `CiRunManager.start` (он же переносит карточку в
`development`), кладёт в `fix_context_json` `stepId=integration_tests:<runId>`,
хвост из сводки, лога и команд (последние 50 000 символов) и список
обязательных automatable-кейсов без ссылки на текущем SHA, после чего
`linkIntegrationTestFixRun` сохраняет `linkedFixRunId`; повторный вызов
возвращает уже связанный `ci_run`. В отличие от Component QA сам
integration-ран при этом не переводится в `failed`. URL-хелперов в
`protocol.ts` для этой стадии нет — пути собраны строками в
`createQaRest`; методы `getIntegration`/`startIntegration`/`cancelIntegration`/
`completeIntegration`/`fixIntegration` в `RendererQaBridge` опциональны.

**Панель.** `QaStageRunPanel` стал диспетчером: для `stage='integration_tests'`
монтируется внутренний `IntegrationTestPanel`, для `automated_qa` — прежний
`GenericQaStageRunPanel` поверх `qa_stage_runs` (вкладка «Component QA»
по-прежнему монтирует `ComponentQaPanel`). Живёт панель на вкладке
«Интеграционные тесты», а не внутри «Ручного QA». Без `window.qa.getIntegration`
она печатает «Стадия недоступна». Показывает причины недоступности запуска,
ветку/SHA/попытку, блокеры, тест-кейсы с пометкой «автоматизируемый/исключён» и
ссылками на файлы тестов текущего SHA, команды с exit code и длительностью,
потоковый лог (раскрыт у running), сводку и историю попыток; действия —
«Запустить», «Отменить», «Повторить» (тот же `startIntegration`), «Отправить на
доработку», «Перейти к Automated QA» (активна только при `canComplete`). Пока
есть активный ран, состояние опрашивается раз в 2 секунды, а ответ старше
локального снимка (сравнение по `finishedAt`/`startedAt`/`createdAt`)
отбрасывается.

## Жизненный цикл и переходы

Integration Tests starts through `POST …/qa/integration/runs` or the autopilot
coordinator. `startIntegrationTestRun` checks QA permission, the current column,
pushed workspace, successful development run and readiness snapshot. Failed
preconditions create an auditable blocked run. Active runs for the same SHA and
snapshot are reused. With no mandatory automated cases and justified exclusions,
startup records `skipped` and transactionally moves the task to `automated_qa`.

A normal run executes in the saved development workspace, records command results,
logs and case coverage, and leaves the implementation and tests in the task branch.
After success, the coordinator callback invokes `completeIntegrationTestRun`.
Explicit completion uses the same method: it rechecks status, command results,
blockers, current SHA, semantic version, mandatory coverage and workflow legality
before moving to `automated_qa`. Failed, blocked, cancelled or stale runs require
a retry or development fix. Sources: `apps/server/src/db/repos/ci.ts`,
`apps/server/src/ci/integrationTests.ts`, `apps/server/src/routes/qa.ts`.

Automated QA стартует явным `POST …/qa/runs/automated_qa` либо координатором
автопрохода, когда task уже находится в системной колонке `automated_qa`.
Повторный старт возвращает существующий активный ран. Попытка хранится в
`qa_stage_runs` со `stage='automated_qa'`: там лежат статус и номер попытки,
инициатор, ветка/SHA, текущий шаг, progress, потоковый лог, result, причины gate,
ошибка и временные метки. Внутренний `completeQaStageRun` при
`result.gatePassed === true` транзакционно ставит `success` и переводит карточку
в `manual_qa`; неуспешный ручной запуск сам колонку не меняет.

`createAutomatedQaRunner` исполняет `projects.automated_qa_command` (пустое
значение нормализуется в `npm test`) через общий `CommandExecutor` в последнем
pushed development-workspace, на его `agent_id`, с `CI=1` и общим лимитом 30
минут. Команда и stdout последовательно дописываются в `log_json` (хранятся
последние 2000 кадров); ненулевой exit code, timeout, потеря исполнителя и
недоступный workspace сохраняются как понятная ошибка. Отмена прерывает
`AbortController`. При старте сервера активные Automated QA-попытки, в отличие
от остальных generic QA-ранов, переводятся обратно в `queued` и запускаются с
тем же id и накопленным логом. Автоматическая реакция карточки на результат
описана в [task-autopilot.md](task-autopilot.md).

## Справка об автоматизации на канбане

`KanbanBoard` показывает кнопку «i» по semantic type, а не по редактируемому
названию, только для шести стадий: `preparation`, `development`,
`component_qa`, `integration_tests`, `automated_qa`, `merge`. Диалог
описывает условия старта и отказа, этапы, результат, хранение и дальнейшее
использование. Кнопка гасит pointer-событие, поэтому не начинает перенос колонки;
диалог получает фокус на кнопке закрытия, закрывается этой кнопкой, Escape или
кликом по фону и возвращает фокус инициатору. На узких экранах он становится
нижней панелью с прокручиваемым телом. DOM-тесты фиксируют выбор по semantic type,
возврат фокуса, Escape и отсутствие reorder.

## Проверки

Сервер по `qa_stage_runs` покрыт двумя кейсами в
`apps/server/src/db/database.qa.test.ts`: независимость и идемпотентность
историй трёх этапов с переходами по гейту и восстановление прерванных ранов в
`interrupted`.

Integration tests добавили db-кейсы там же (общая фикстура
`integrationFixture` ставит карточку в `integration_tests` и подменяет
`readiness_json`): один активный ран и физическая идемпотентность повторного
старта, инфраструктурная блокировка для отсутствующего, повреждённого или
JSON-null readiness-снимка с успешной новой попыткой после восстановления,
`skipped`-ветка с переездом в `automated_qa`, пометка предыдущего рана
`stale/sha_changed` после смены SHA workspace. В `packages/shared/src/qa.test.ts`
— два кейса: `validateIntegrationTestDiff` отсеивает нетестовые пути, и
`integrationTestGate` привязан к SHA и семантической версии, переиспользуя
`canCompleteAutomation`. UI — два DOM-теста `QaStageRunPanel.dom.test.tsx` (лог
и отмена активного рана; причины недоступности запуска плюс фолбэк «Стадия
недоступна»); прежние три теста generic-панели удалены вместе с ними.

Ручной возврат на доработку после QA отдельно закреплён маркерными сценариями
коммита `991a960a`. Серверный `apps/server/src/routes/projects.test.ts`
покрывает упорядоченную и закрытую членством историю (`TC-API-1`),
идемпотентный POST и конфликт payload (`TC-API-2`), запрет при активном ране
(`TC-NEG-1`), чужой upload (`TC-NEG-2`) и атомарное сохранение с возвратом в
`preparation` (`TC-INT-1`). DOM-тесты
`NewTaskCardView.dom.test.tsx` проверяют отправку критерия и готового вложения
(`TC-UI-1`), сохранение черновика при ошибке (`TC-UI-2`), серверную историю и
`missing`-файл (`TC-UI-3`), блокировку активным раном и переключение версии
(`TC-NEG-1`, `TC-REG-1`); `KanbanBoard.dom.test.tsx` сохраняет регрессионный
кейс прокрутки legacy-карточки (`TC-REG-1`).

Не покрыты: маршруты `…/qa/integration` (включая идемпотентность fix), проверка
диффа и классификация отказов внутри runner'а, `completeIntegrationTestRun` на
уровне БД, видимость и автовыбор вкладок в `TaskModal`, запрет второй активной
попытки на уровне БД. 12 сторис `QaStageRunPanel.stories.tsx` не обновлены: они
подставляют только `listStageRuns`, поэтому четыре стори стадии
`integration_tests` теперь рисуют фолбэк «Стадия недоступна».
