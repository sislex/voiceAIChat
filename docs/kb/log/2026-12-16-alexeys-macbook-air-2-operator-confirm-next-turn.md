---
title: operator-confirm-next-turn
date: 2026-12-16
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# operator-confirm-next-turn

## Что сделано

- Проверка режима «Оператор» в браузере на дешёвых моделях (gpt-6-luna, gpt-5.6-luna).
- Код подтверждения `confirm`-инструментов принимается только после нового сообщения пользователя.
- `repo_changes` объясняет 404 GitHub (устаревшее закрепление коммита).

## Что выяснили (факты, которых не было в KB)

- Сервер не мешал модели подтвердить действие самой в том же ходе: код возвращался модели и сразу принимался.
- Закрепление `@voicechat/chat-app` 0.2.0 указывает на коммит 29f9fbf, которого больше нет в sislex/sislexa-core-ui.

## Куда занесено

- docs/kb/features/kb-usage.md
