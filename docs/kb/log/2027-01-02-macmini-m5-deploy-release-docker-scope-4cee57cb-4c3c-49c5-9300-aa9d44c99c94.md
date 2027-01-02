---
title: deploy-release-docker-scope
date: 2027-01-02
machine: macmini-m5
author: unknown
---

# Границы уборки Docker после выпуска (SISL-1168)

В [разделе о выполнении выпуска](../deploy.md#release-train-execution-c01)
уточнили, что глобальный prune разрешён только на Unix-сокете Colima default.
На других локальных сокетах удаляются только старые теги репозиториев
`ghcr.io/sislex/` из журнала успешных публикаций выпуска. Удалённые Docker
пропускаются. Все 16 тестов `scripts/release-train-docker.test.mjs` прошли.
