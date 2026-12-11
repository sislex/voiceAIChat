---
title: minimal-speech
date: 2026-12-10
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# minimal-speech

## Что сделано

- В минимальной сборке речь включается настройками `PUBLIC_STT_RUNNER_URL/TOKEN` и `PUBLIC_TTS_RUNNER_URL/TOKEN` в `.env` состояния: адреса уходят в Core, тариф `standard` получает `voice.stt` / `voice.tts`.

## Что выяснили (факты, которых не было в KB)

- Речь в минимальной сборке была выключена дважды: пустые адреса сервисов речи и тариф только с `chat.use`. Режим `VC_CHAT_TEXT_ONLY` на речь не влияет.

## Куда занесено

- docs/kb/deploy.md («Public minimal build»), deploy/public/README.md («Speech (optional)»)

## Открытые вопросы / что осталось

-
