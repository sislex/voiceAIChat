---
title: stand-files-search
date: 2026-12-28
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# stand-files-search

## Что сделано

- Операция `grep` в git-операциях стенда пользователя: поиск строки по всем файлам папки стенда на его машине.

## Что выяснили (факты, которых не было в KB)

- `awk` на macOS обрезает строку на NUL, поэтому вывод `git grep -z` передаётся через base64.
