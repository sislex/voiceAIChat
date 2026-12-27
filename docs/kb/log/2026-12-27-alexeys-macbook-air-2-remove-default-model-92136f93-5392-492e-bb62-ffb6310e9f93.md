---
title: remove-default-model
date: 2026-12-27
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# remove-default-model

- Пункт «Default» удалён из меню Claude: модель всегда выбирает пользователь (решение владельца 27.12.2026).
- Новые и прежние записи `default` читаются как «модель не выбрана»; ход без модели отклоняется с просьбой выбрать, другая модель не подставляется.
- Тестовые учётные записи сервера получают модель в `src/test/chosenModel.setup.ts`, пустое состояние проверяет `modelChoice.test.ts`.
- Тесты Лаборатории переведены на Sonnet 5.6.
