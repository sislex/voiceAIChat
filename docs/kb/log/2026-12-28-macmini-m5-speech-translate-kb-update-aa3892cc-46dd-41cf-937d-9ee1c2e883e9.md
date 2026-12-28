---
title: speech-translate-kb-update
date: 2026-12-28
machine: macmini-m5
author: unknown
---

# speech-translate-kb-update

## Что сделано

- Сверены реализация Core, общий контракт и minimal-discovery для живого перевода речи.
- Обновлены review-записи затронутых тем и локальный индекс.

## Что выяснили (факты, которых не было в KB)

- Translate требует одновременно `voice.stt` и `voice.tts`, имеет отдельный runner и три разрешённые операции.
- Heartbeat проверяет обе стороны каждые 30 секунд; действующий WebSocket не переавторизуется после upgrade.
- Minimal-discovery игнорирует незнакомый `translate` и продолжает настраивать только STT/TTS.

## Куда занесено

- `docs/kb/fragments/stt-tts.md/2026-12-28-98cf2e76-729f-411b-b86a-91781ae8e490.md`
- `docs/kb/fragments/shared.md/2026-12-28-518bf5ce-491a-4e62-b594-9e23235f5d3c.md`
- `docs/kb/fragments/protocol.md/2026-12-28-f2922e0d-21ae-4af0-9c24-f944deb5844b.md`

## Открытые вопросы / что осталось

- Нет.
