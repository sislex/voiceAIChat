---
updated: 2026-12-25
checked: b54e00d7f

title: STT Runner: внутренний протокол, ресурсы и lifecycle
areas:
  - apps/server/src/stt
  - apps/server/src/session.ts
  - apps/server/src/server.ts
  - apps/server/src/config.ts
  - apps/server/src/stt/client.ts
  - Dockerfile
  - docker-compose.yml
---

# STT Runner: внутренний протокол, ресурсы и lifecycle

Module details: `voice:README.md`

## Core image build boundary

Core's Dockerfile retries transient npm archive downloads three times with
10–60 second backoff. It does not build the extracted Voice runner. Runner
URLs/tokens and Voice Compose wiring remain unchanged by the Core availability
repair; Core now reports runner outages through additive public error metadata.

## Граница подсистемы

Основной сервер не знает путей к этим ресурсам: `RemoteSttClient` связывает публичную голосовую сессию с внутренним runner, а REST-маршруты моделей проксируют административные операции. Legacy `SttEngine` оставлен как инъекция для существующих unit-тестов; production выбирает remote-клиент по `VC_STT_RUNNER_URL` и `VC_STT_RUNNER_TOKEN`.

Публичный браузерный `/ws` и сообщения `stt.partial` / `stt.final` не изменились. `sttSession.ts` создаёт UUID run, пересылает PCM без промежуточного WAV и при dispose отправляет cancel. События runner преобразуются обратно в публичные сегменты: миллисекунды переводятся в секунды, отсутствие speaker становится `speakerId=1`.

## Core proxy base paths

`RemoteSttClient` appends both HTTP and WebSocket paths to the configured base,
preserving `/api/speech-runner/v1/stt` when using another Core. The consumer uses
its models/full token; the provider substitutes the private runner token and
checks `voice.stt`. Existing three-second client deadlines remain in force.
See [speech API](stt-tts.md#speech-api-proxy).

## Протокол v1

The versioned wire types and validators are owned by `@voicechat/voice-contracts/stt` in `sislex/voice`. Core's `stt/client.ts` defines its consumer port; `stt/remoteClient.ts` imports the owner protocol.

Клиент открывает WS `/v1/transcribe`, первым текстовым кадром отправляет `start` со `schemaVersion=1`, runId, моделью, языком и фиксированным форматом mono PCM16 16 kHz; затем идут бинарные PCM-кадры и текстовый `end` или `cancel`.

Контракт событий допускает `ready`, `partial`, `final`, `error`, `cancelled` и `completed`.

## Transport failures

`RemoteSttClient` bounds authorization plus WebSocket connection to at most three
seconds. Socket errors and unexpected closes produce one `runner_unavailable`
consumer event with `Распознавание речи пока недоступно` and `retryable: true`;
queued PCM is discarded. `sttSession` forwards code/retryability and stops recording.
The internal owner wire error union is unchanged: Core extends its consumer event
type locally. Normal terminal events do not turn a subsequent close into an outage.

The Core process's default memory threshold is disabled for remote STT by
`speechMemOverrides`; an explicit `VC_MIN_MEM_STT` still applies. Health and
model availability checks remain independent of that override.

## Модели и health

Core's `speechMemOverrides` removes the default local memory threshold for a
configured remote speech runner. An explicit `VC_MIN_MEM_STT/TTS` override still
applies; runner health, model availability and authorization remain independent
checks. See [speech availability](stt-tts.md#доступность-функций).


Сервер опрашивает health при сборке, каждые 10 секунд и перед status/capabilities. Для STT нужны доступный бинарь runner и установленная выбранная модель; их отсутствие выключает только STT. `/api/stt/models`, download и delete работают через `SttClient`, поэтому сервер не читает volume моделей.

## Контейнер и запуск

In Core Compose, the STT service is a server dependency.
Server uses the configured runner URL/token; a consumer may instead configure
another Core's speech proxy URL and its API token.
