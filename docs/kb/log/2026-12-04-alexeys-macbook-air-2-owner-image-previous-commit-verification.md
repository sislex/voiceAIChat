---
title: owner-image-previous-commit-verification
date: 2026-12-04
machine: alexeys-macbook-air-2
author: alexeyrozhnov
---

# owner-image-previous-commit-verification

## Что сделано

- Сверены с merge SHA источники предыдущего коммита, fail-closed поведение и post-up проверка owner images.
- Уточнены tracked areas и эксплуатационный контракт в темах деплоя, релизов и тестирования.

## Что выяснили (факты, которых не было в KB)

- Deploy-operation записи просматриваются от новых к старым: для выбранного target используется `previousCommit`, а для успешной операции установленного checkout — `observedCommit`.
- Успешная post-up проверка требует совпадения эффективной ссылки Compose, ссылки контейнера и Docker ID, адресуемого локальной ссылкой.

## Куда занесено

- `docs/kb/deploy.md`
- `docs/kb/features/releases.md`
- `docs/kb/testing-operations.md`

## Открытые вопросы / что осталось

- Нет.
