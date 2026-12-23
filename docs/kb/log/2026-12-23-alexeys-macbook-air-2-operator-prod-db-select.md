---
title: operator-prod-db-select
date: 2026-12-23
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# operator-prod-db-select

- Новый инструмент `prod_db_select`: один запрос SELECT или WITH к базе прода только на чтение, до 200 строк, тайм-аут 15 с.
- `prod-ops.sh` получил подкоманду `select <base64>`; сессия открывается с `default_transaction_read_only=on`.
- Файл сценария на проде ставится вручную — после выпуска его нужно обновить на хосте.
- Тема: `server-internals.md`.
