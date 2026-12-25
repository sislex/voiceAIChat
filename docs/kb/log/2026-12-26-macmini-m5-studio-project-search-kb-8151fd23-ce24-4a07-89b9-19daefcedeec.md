---
title: studio-project-search-kb
date: 2026-12-26
machine: macmini-m5
author: unknown
---

# studio-project-search-kb

## Что сделано

- Сверены проектный поиск Studio 13.7, хранение истории корзины и подготовка native demo.
- Дополнены канонические темы protocol и deploy; восстановлен alias искомого deploy-раздела.

## Что выяснили (факты, которых не было в KB)

- Демо-подготовка создаёт для `user` и `admin` 1/2/3 успешных попытки без проекта, в Alpha и Beta для обеих целей `store` и `preview`.
- Стабильные operation ID не дают повторной подготовке удвоить историю.
- На минимальном стенде допуск к Alpha/Beta использует Identity grants, а статистический cohort сохраняет отпечаток эффективных session grants.

## Куда занесено

- `docs/kb/fragments/protocol.md/2026-12-26-f25718d2-f250-4b71-b5ad-60adb41e2a8a.md`
- `docs/kb/fragments/deploy.md/2026-12-26-9c681a87-3142-4051-a807-6a1bb8595f2e.md`
- `docs/kb/deploy.md` (alias раздела)

## Открытые вопросы / что осталось

- Нет.
