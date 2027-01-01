---
title: camera-diagnostics-filter
date: 2027-01-01
machine: 192-168-1-5
author: sislex
---

# Фильтрация диагностики камеры

В теме machines уточнены формат суффикса агента 0.35.8 и приоритет полей
по agents/mediaError.ts и agents/registry.ts. Явный media_failed допускает
детали снимка, неизвестный код теряет их при замене на media_failed.

Для shared сверены packages/shared/src/remoteMedia.ts и apps/server/package.json,
для protocol — routes/agents.ts и routes/remoteMedia.test.ts, для server-internals —
machines/internalApi.ts, machinesBridge/httpMachines.ts и agents/remoteMedia.ts.
Дополнены существующие фрагменты всех четырёх тем.
