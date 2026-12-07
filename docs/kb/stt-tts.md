---
title: Речь: Whisper (STT) и Piper/say (TTS)
updated: 2026-12-07
checked: f4ac63396
areas:
  - apps/server/src/stt
  - apps/server/src/stt/client.ts
  - apps/server/src/tts
  - apps/server/src/system
  - scripts/dev-web.sh
---

# Речь: Whisper (STT) и Piper/say (TTS)

Module details: `voice:README.md`

## Путь звука

Браузер по-прежнему отдаёт Int16 PCM бинарными кадрами публичного `/ws`; его контракт не менялся. `apps/server/src/stt/sttSession.ts` через `RemoteSttClient` открывает защищённый внутренний WS `STT Runner /v1/transcribe`, передаёт управляющий JSON и исходные PCM-чанки. Разрыв браузерной сессии вызывает cancel связанного remote run. The internal schemaVersion=1 wire contract belongs to `@voicechat/voice-contracts/stt`; Core preserves the public `stt.partial` / `stt.final` frames.

Озвучка также вынесена из сервера: `apps/server/src/tts/ttsSession.ts` создаёт ресурсный запуск через `TtsClient`, получает готовый WAV отдельным запросом и сохраняет публичный WS-кадр `tts.audio`. Текст чистится через `packages/shared/src/textPrep.ts`, режется на фразы `sentences.ts`.

## Где лежат бинари и модели

| Что | env | Дефолт |
|---|---|---|
| Server → Runner | `VC_STT_RUNNER_URL`, `VC_STT_RUNNER_TOKEN` | не настроен |

Сервер больше не ищет и не запускает ни Whisper, ни TTS-бинари. Для remote STT обязательны `VC_STT_RUNNER_URL` и `VC_STT_RUNNER_TOKEN`, для TTS — `VC_TTS_RUNNER_URL` и `VC_TTS_RUNNER_TOKEN`.

## Скачивание моделей и голосов

Core model operations use `SttClient`: серверные `/api/stt/*` являются прокси и не вычисляют пути к моделям.

Сервер проксирует список и удаление через `TtsClient`; старые серверные каталог разрешённых загрузок и downloader удалены, поэтому публичный каталог показывает только установленные голоса и не предлагает скачивание.

## Неблокирующий мастер первого запуска

Возобновляемый мастер хранит прогресс в версионированном `Settings.onboarding`; контракт, начальное состояние, переходы и проверка входящего settings patch находятся в `packages/shared/src/types.ts`. Пять независимых шагов проверяют microphone/Whisper, TTS, Claude/Codex, выбранную машину и полный голосовой запрос. У каждого шага один из статусов `idle`, `checking`, `success`, `warning`, `error` или `skipped`, фиксированная безопасная диагностика и явные действия повтора и пропуска. Закрытие мастера не блокирует чат, из настроек его можно открыть снова, а отдельный reset заменяет только onboarding-прогресс.

При восстановлении сохранённый `checking` становится `warning`, поэтому reload или restart не создаёт вечную проверку, ложный успех и автоматический повтор записи либо запроса. Отпечатки относящихся к шагу настроек переводят только затронутый результат в предупреждение; переход любого шага сбрасывает зависимый итоговый voice-тест, но не независимые успехи. Ошибка сохранения остаётся видимой и предлагает явный повтор.

`installRemoteBridges`, shared by web and Electron, exposes a lazy
`RendererOnboardingBridge`. Each check opens a private WebSocket so STT/TTS
events are separate from chat. Recording starts only on a click; closing, reset
and timeout release that capture. TTS success requires decoded audio and playback
completion through its own AudioContext. Model/voice presence is not success.
The LLM check reads both providers' access and login states, then probes a
permitted provider in a separate test conversation. Voice transcripts and replies
are ordinary test-chat messages, not onboarding-state fields. The progress
stores only fixed diagnostics and configuration identifiers. Each active stage has
a 120-second timeout; a slow earlier stage does not consume the next stage's budget.

`e2e/settings.e2e.test.ts` covers the renderer in Chromium and Electron, server
restart and isolated reset, and one representative wizard pass (light theme,
1280×720) reached by touch and completed from the keyboard. Theme, viewport,
safe-area and keyboard-occlusion geometry belongs to Core UI's own suites.
Screenshots are written to `VC_VISUAL_ARTIFACTS` when set. Existing
`SettingsModal.stories.tsx` covers settings loading and missing voices; wizard
states are covered by component tests and the integrated browser matrix. A page
`ToolFrame` without close/Escape actions does not register a dialog layer: the
empty chat page can mount after the wizard and must not steal its Escape key.

The real voice E2E requires built web assets, Electron dependencies/Xvfb and
reachable authorized speech/LLM runners. It accepts `VC_QA_STT_URL/TOKEN`,
`VC_QA_TTS_URL/TOKEN` and `VC_QA_LLM_URL/TOKEN`; the production queue can discover
local runner containers without printing their credentials. `VC_QA_LLM_SERVICE`
selects the local LLM container (default `runner-work`). Its temporary server uses
an isolated data directory. Full Chromium (`channel: 'chromium'`) supplies a
controlled WAV microphone through its fake-device switches; Whisper, the selected
CLI and TTS remain real services. The test records boundary timestamps and waits
for actual AudioContext playback completion. Missing prerequisites fail the test
instead of skipping required coverage.

## Доступность функций

Core retains resource thresholds and probes both runners at `/v1/health` on startup, every 10 seconds, and on capability requests. Results are cached for session admission and recover without a restart. Missing TTS configuration remains a separate diagnostic. Outages return `Распознавание речи пока недоступно` or `Озвучка пока недоступна`, with additive `code: runner_unavailable` and `retryable: true` fields in capabilities and public speech error events. Missing STT models use `model_unavailable`; tariff denial overrides outage metadata with `tariff_denied` and `retryable: false`. STT authorization/WebSocket connection and HTTP requests, and TTS HTTP requests including response bodies, are bounded to at most 3 seconds. TTS polling reports transport failures with the same user error; a failed synthesis (including a missing voice) preserves its own diagnostic. One speech subsystem failing does not disable the other or text chat.

## Локальная сборка на macOS (проверено)

`scripts/dev-web.sh` is the Core development launcher.

## Independent Voice repository

The message composer and conversation orchestration stay in Chat.
The host connects browser playback to UI telemetry.

Core verifies version/API/environment/consumer
before opening an STT WebSocket, buffers audio while verification is pending, and
cancellation prevents a delayed connection. Each new connection rereads its token
file, so rotation needs no process restart. Legacy runner URL/token settings remain
available for migration.
