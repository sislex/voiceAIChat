---
updated: 2026-12-25
checked: 034a3ef36
title: Речь: Whisper (STT) и Piper/say (TTS)
areas:
  - apps/server/src/stt
  - apps/server/src/stt/client.ts
  - apps/server/src/tts
  - apps/server/src/routes/speechRunner.ts
  - apps/server/src/auth/modelTokens.ts
  - apps/server/src/system
  - scripts/public-build.mjs
  - scripts/dev-web.sh
---

# Речь: Whisper (STT) и Piper/say (TTS)

## Speech latency and browser token transport

`RemoteTtsClient` long-polls status with waitMs=1500 and requests format=m4a
when the caller asks for compressed audio; older runners may still return WAV.
`ttsSession.ts` starts up to three queued synthesis jobs by default while
delivering audio in FIFO order. Cancellation clears the generation and cancels
all known run IDs, including a late creation. Text preparation splits mixed
Latin/Cyrillic phrases, bounded to 64 parts; one- or two-letter English fragments
in mixed input request language en. A long first phrase may split at a clause
boundary to reduce initial latency. The public tts.audio frame remains base64
audio decodable by the browser.

For browser speech WebSockets, `auth/modelTokens.ts` accepts a token offered
as the sislexa-bearer subprotocol when Authorization is absent. It maps this to
Bearer only under the speech API prefix and retains verified Identity scope,
tenant and tariff checks; this is not authority for other Core APIs.

`scripts/public-build.mjs` prepares Core/Identity schemas before launching
services, applies discovered speech capabilities to the standard tariff, and
waits for health/readiness. It records the minimal dev workspace for stand
discovery. Credentials remain private configuration, never the stand record.

Module details: `voice:README.md`

## Путь звука

Core's `ttsSession.ts` splits prepared text at Latin/Cyrillic transitions
(up to 64 parts per split) and can shorten the first long chunk at a clause
boundary. It starts synthesis ahead with a default window of three items,
requests compressed audio and delivers chunks in order.
In mixed text a phrase with just one or two Latin letters gets an explicit
English language hint.

Браузер по-прежнему отдаёт Int16 PCM бинарными кадрами публичного `/ws`; его контракт не менялся. `apps/server/src/stt/sttSession.ts` через `RemoteSttClient` открывает защищённый внутренний WS `STT Runner /v1/transcribe`, передаёт управляющий JSON и исходные PCM-чанки. Разрыв браузерной сессии вызывает cancel связанного remote run. The internal schemaVersion=1 wire contract belongs to `@voicechat/voice-contracts/stt`; Core preserves the public `stt.partial` / `stt.final` frames.

Core's `ttsSession.ts` prepares text with `prepareTtsText`, splits mixed Latin and
Cyrillic phrases and can shorten the first sentence at a clause boundary.
It synthesizes ahead (default 3) and delivers audio in order. The remote client
long-polls run status with `waitMs`. The session requests compressed audio
(`?format=m4a`) for the public `tts.audio` frame even though the synthesis
request specifies WAV.
Runners without compression can return WAV. Cancellation clears the queue
and cancels known run IDs.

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

## Speech API proxy

Set `VC_SPEECH_API_PROXY=true` on the providing Core (default false).
`ANY /api/speech-runner/v1/stt/*` and `/tts/*` forward to the configured
`VC_STT_RUNNER_URL/TOKEN` and `VC_TTS_RUNNER_URL/TOKEN`. Use a models or full
API Bearer token; the token's tenant must match its verified account, with
`voice.stt` or `voice.tts` respectively. Core replaces the caller credential
with the runner service credential. The pinned Identity version recognizes
`access=models` only under the model API prefix, so `auth/modelTokens.ts`
authenticates a speech request against the equivalent model-health authority,
then validates the original request's models/full scope, verified tenant and
speech tariff inside Core. This compatibility mapping does not grant access to
other Core APIs.

For browser WebSockets under the speech API prefix, offer a plain protocol
first and `sislexa-bearer.<token>` second. When Authorization is absent,
`auth/modelTokens.ts` extracts the token from the offered protocols and
uses it as the Bearer credential.

The proxy accepts the configured runner address as is, over `http:` or `https:` (no loopback-only rule): it is the operator's own setting, the same one Core's speech clients use, and production reaches its runners over plain HTTP inside the private network. An HTTPS-or-loopback check here made production answer `runner_unavailable` and hide `speechProxy` (0.1.649).

The proxy defaults to deny before opening an upstream connection. Allowed
operations use `STT_RUNNER` and `TTS_RUNNER` from `@voicechat/voice-contracts`:
HTTP GET health, STT models and TTS voices; TTS POST runs, GET run status/audio
and DELETE a single run (cancellation); WebSocket GET STT transcribe only.
Other method/path/transport combinations return 403 `speech_proxy_forbidden`,
including voice/model deletion, model downloads and voice-download resources.
Resource IDs cannot contain encoded separators or traversal segments. Query
parameters do not expand the allowed operation.

Consumer `RemoteSttClient` model delete/download and `RemoteTtsClient.deleteVoice`
reject a 403 as an ordinary operation error; subsequent health, listing and
speech operations remain available. When an STT model download is started through
`ModelDownloadManager`, that rejection changes the manager state to `error` and
emits `stt.downloadError` with the client error message, without emitting
`stt.downloadDone`. Proxy integration tests exercise these real clients and the
download manager against a fake runner and assert that denied requests never
reach it.

The default limits per token
(shared across both kinds) are eight concurrent connections and 120 requests
per minute; HTTP bodies and WebSocket frames are limited to 16 MiB. HTTP bytes,
status and application headers and WebSocket text/binary frames pass through
without body transformation or whole-response buffering. Hop-by-hop headers,
cookies, credentials and redirect locations are not forwarded. Establishing
the upstream HTTP response or WebSocket takes at most 2.5 seconds; caller speech
clients retain their three-second deadlines. Disabled proxy returns 503
`speech_proxy_unavailable`; missing/unreachable runner returns 503
`runner_unavailable`; tariff refusal returns 403 `tariff_denied`.

The model API health advertises `capabilities.speechProxy: ["stt","tts"]`
only for configured, healthy runners allowed by the caller's tariff. A consumer
uses `<Core origin>/api/speech-runner/v1/stt` or `/tts` as its runner base
and the same models token. `RemoteSttClient` strips the leading slash from both
HTTP and WebSocket runner paths before resolving them against the normalized
base; `RemoteTtsClient` does the same for every HTTP operation. This is required:
resolving the Voice contracts' absolute `/v1/*` paths directly would discard the
speech-proxy prefix and address the provider Core root instead.
Core currently has no speech usage settlement: proxy calls log owner, token ID,
kind and status, without tokens, paths, text or audio.

Minimal dev and Docker startup discover this capability when
`PUBLIC_CHAT_MODEL_API=true`, using the configured CA if present. Discovery
is optional and failure does not stop startup. Explicit speech URL or token
keys in the state `.env`, including empty values, take precedence.
Native dev reads these settings from the selected state. For example,
`--instance accept` selects `.public/dev-accept/.env` by default. The port
offset changes local service addresses and leaves configured speech runner
URLs unchanged.
See [minimal deployment](deploy.md#public-minimal-build-sislexa-by).

## Доступность функций

Local-process memory thresholds do not apply to a configured remote speech
runner unless `VC_MIN_MEM_STT` or `VC_MIN_MEM_TTS` explicitly overrides them.
`server.ts` passes `speechMemOverrides` into `computeCapabilities`; the helper in
`system/capabilities.ts` substitutes zero only when the corresponding runner is
remote and its explicit override is absent. The remote service uses its own host
memory. Core probes both runners at `/v1/health` on startup, every 10 seconds,
and on capability requests. The cached health results gate new speech sessions;
a later successful probe restores availability without restarting Core. Missing
TTS configuration remains a separate diagnostic, and one speech subsystem
failing does not disable the other or text chat.

Every STT HTTP request and the combined authorization/WebSocket connection attempt are limited to at most three seconds. TTS applies the same upper bound to each HTTP request, including reading its response body, so create, polling and audio retrieval fail quickly when the runner is unreachable. Transport failures produce the user messages `Распознавание речи пока недоступно` or `Озвучка пока недоступна` and preserve additive `code: runner_unavailable`, `retryable: true` metadata through capabilities and public speech error events.

Unavailable STT models remain distinct as `model_unavailable`; tariff denial overrides runner state with `tariff_denied`, and both are non-retryable. A TTS synthesis that reaches a terminal failure, including a missing voice, also preserves the runner's own diagnostic instead of being recast as an availability outage.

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
