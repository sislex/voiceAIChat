---
title: windows-cmd-installer
date: 2026-12-04
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# windows-cmd-installer

## Что сделано

- Core закрепляет агент 0.27.0 и контракты 1.6.0: установщик Windows на cmd.exe без PowerShell и WSL.
- Новый публичный маршрут `/api/agents/install-windows.cmd`; команда «для Windows» теперь `cmd /d /c "… vc-agent-install.cmd <conn>"`.
- Автообновление Windows выбирает команду по оболочке из телеметрии (Git Bash / cmd / старый PowerShell-путь).

## Что выяснили (факты, которых не было в KB)

- Консоль у новых пользователей Windows не работала: агент брал из PATH `System32\bash.exe` (лаунчер WSL), а MinGit не содержит `bin\bash.exe`.
- Список публичных путей — в Identity (`isPublic`), поэтому Core отдаёт cmd-установщик в `onRequest`, до проверки токена.

## Куда занесено

- docs/kb/machines.md

## Открытые вопросы / что осталось

- Добавить `install-windows.cmd` в `isPublic` Identity и убрать обход через `onRequest`.
- Проверить на реальной Windows без PowerShell.
