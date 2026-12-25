---
title: TTS Runner: ресурсный API, движки и жизненный цикл WAV
updated: 2026-12-25
checked: a7cbda58d

areas:
  - apps/server/src/tts
  - apps/server/src/tts/client/types.ts
  - apps/server/src/session.ts
  - apps/server/src/server.ts
  - apps/server/src/config.ts
  - Dockerfile
  - docker-compose.yml
---

# TTS Runner: ресурсный API, движки и жизненный цикл WAV

Module details: `voice:README.md`

## Core image build boundary

Core's Dockerfile retries transient npm archive downloads three times with
10–60 second backoff. It does not build the extracted Voice runner. Runner
URLs/tokens and Voice Compose wiring remain unchanged by the Core availability
repair; Core now reports runner outages through additive public error metadata.

## Граница подсистемы

Основной сервер не импортирует реализации движков: production использует `RemoteTtsClient`, а тесты инъектируют `FakeTtsClient`. The versioned request, resource, health and error contracts come from `@voicechat/voice-contracts/tts`, owned by `sislex/voice`.

## Движки и голоса

Старый серверный каталог скачиваемых голосов и серверная загрузка с HuggingFace удалены; совместимый публичный каталог сервера теперь показывает только установленные голоса и `downloadable: false`.

## Сервер и браузерная сессия

Core also passes its TTS client to the remote MCP bridge. For text input,
`machine_speaker_say` checks the conversation account's `voice.tts` capability,
requests WAV with the selected voice or `DEFAULT_SETTINGS.voice`, then sends
the audio via `media.play`. Direct base64 audio skips synthesis.

`apps/server/src/tts/ttsSession.ts` preserves FIFO delivery while preparing up to
three queued synthesis jobs by default. It requests compressed audio (AAC when
supported, otherwise WAV) and sends the existing base64 `tts.audio` frame.
Barge-in and WebSocket close cancel all known runs and invalidate late results;
`ownerId` binds synthesis to the user. An individual failure emits `tts.error`
without blocking text chat or STT. See [speech latency](stt-tts.md#speech-latency-and-browser-token-transport).

Публичные маршруты голосов проксируются через `TtsClient`, поэтому сервер не вычисляет пути и не удаляет файлы сам. Если URL или токен runner не настроены, `capabilities.tts` становится недоступной независимо от STT и текстового чата.

## Core proxy base paths

`RemoteTtsClient` appends health, synthesis, status and audio paths to its runner
base, preserving `/api/speech-runner/v1/tts` when another Core supplies speech.
The consumer uses its models/full token and the provider checks `voice.tts`
before substituting its service token. See [speech API](stt-tts.md#speech-api-proxy).

## Health and transport failures

Core's `speechMemOverrides` removes the default local memory threshold for a
configured remote speech runner. An explicit `VC_MIN_MEM_STT/TTS` override still
applies; runner health, model availability and authorization remain independent
checks. See [speech availability](stt-tts.md#доступность-функций).


Core calls `/v1/health` at startup, every ten seconds and on capabilities requests.
The cached result controls session admission and recovers without restart.
`RemoteTtsClient` bounds HTTP requests including response bodies to three seconds;
network errors and HTTP 5xx responses become `TtsRunnerUnavailableError`.
Create, status polling and audio retrieval therefore report `Озвучка пока недоступна`
with `code: runner_unavailable` and `retryable: true` through `tts.error`.
Failed synthesis resources retain their own messages, including missing voices.
Missing URL/token configuration remains a separate capability diagnostic.

## Конфигурация и контейнер

Core receives `VC_TTS_RUNNER_URL` and `VC_TTS_RUNNER_TOKEN`; these may identify
a private runner or another Core's speech proxy and API token.

The UI displays TTS errors through `voiceStore.applyTtsError` → shell banner.

## Проверка

Changes to the shared contract require Core consumer checks: изменение общего контракта дополнительно затрагивает сервер и остальные consumers `@voicechat/shared`.
