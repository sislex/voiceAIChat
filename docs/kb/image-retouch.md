---
updated: 2026-12-25
checked: cab8405eb

title: Локальная AI-ретушь изображений
areas:
  - packages/shared/src/types.ts
  - packages/shared/src/ipc.ts
  - packages/shared/src/protocol.ts
  - apps/server/src/server.ts
  - apps/server/src/db/repos/chat.ts
---

# Локальная AI-ретушь изображений

## Core admission

Chat image generation uses a separate [conversation file tool](llm.md#storage-backed-chat-attachments).
It creates a PNG from a text-only drawing request and does not enable the
retouch endpoint. The saved attachment carries a Storage reference in history.

`server.ts` rejects retouch with HTTP 503 `auxiliary_model_disabled` when
`chatTextOnly` is enabled. Otherwise it checks conversation ownership and obtains
attachment history through `db.chat.historyFiles`, before accepting the source
and references. Upload admission has a process-wide 300 requests/minute budget
and a 20 requests/minute per-user budget; rejection returns 429
`upload_rate_limit` with `retry-after`.

Module details: `image-studio:README.md`

## Доверенная граница и обработка

`POST /api/images/retouch` принимает только источник и референсы, уже
принадлежащие текущему разговору либо зарегистрированные в `UploadStore`
для того же пользователя и разговора. Проверка сравнивает `path`, `agentId`
и оба поля storage-ссылки: `spaceId` и `path`.
Редактор загружает новые референсы через `uploads:add` с `conversationId`.
For Storage uploads, the reference uses `attachments/<filename>` in the
virtual conversation space. Retouch reads `file.storage` through
`fileStorage.readFile(userId, spaceId, path)` with access checks. Core resolves
historical addresses after migration and folder renames.
For machine-backed chat uploads, Core resolves the managed chat storage
when available. See [machine bindings](machines.md#default-machine-storage-and-migration). Вложения без storage-ссылки и `agentId`
читаются из runner/server storage с ограниченными корнями, а удалённые — через
файловый API указанной доступной машины.

Image processing and the LLM retouch generator are public exports of the
Image Studio owner package; the former Core implementation files are removed.
Core calls `processImageRetouch` and `llmRetouchGenerator`, supplies authorized
attachment reads and saves the returned PNG through `saveRetouchedImage`.
Managed conversations write into their generated directory under a file lease;
the resulting attachment and image block are persisted as an AI chat message.
