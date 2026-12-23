---
title: local-direct-models
date: 2026-12-23
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# local-direct-models

- В каталог Claude добавлены пять локальных моделей m5 в прямом режиме: Gemma 4 26B A4B, 12B, 31B MLX, Qwen 3.6 35B A3B, GPT-OSS 20B.
- Лаборатория ставит все локальные модели в одну очередь и позволяет опыту поднять число одновременных прогонов (`localParallel`).
- Для работы нужны псевдонимы в `VC_M5_DIRECT_MODELS` раннера и идентификаторы в `VC_CHAT_MODELS` прода.
- Тема: `llm.md`.
