#!/usr/bin/env bash
# Страховка на прод-хосте: поднимает voicechat, если деплой оборвался, не доведя
# контейнер до старта. Ставится systemd-таймером (см. install.sh), раз в минуту.
#
# Почему это нужно: убитый на полпути `docker compose up -d --build` оставляет новый
# контейнер в статусе `created` (или вовсе не создаёт его, успев удалить старый).
# `restart: unless-stopped` тут не спасает — политика рестарта применяется только к
# контейнеру, который хоть раз стартовал.
#
# Чего сторож НЕ делает: не поднимает контейнер из `exited`/`paused` — это состояние
# после намеренного `docker compose stop`. Полностью выключить сторож на время работ:
# `touch "$VC_REPO_DIR/.deploy-paused"` (убрать файл — снова включён).

set -Eeuo pipefail

# The unit's EnvironmentFile keeps only plain `NAME=value` lines: systemd drops every
# `export NAME=value` line, and those carry COMPOSE_FILE and COMPOSE_PROFILES. Without them
# compose reads another set of files and recreates services the deployment never touched.
set -a
if [[ -n ${VC_PRODUCTION_ENV:-} ]]; then
  # shellcheck disable=SC1090
  source "$VC_PRODUCTION_ENV" # tests point the script at their own file
elif [[ -r /etc/voicechat/production.env ]]; then
  source /etc/voicechat/production.env
fi
set +a
: "${VC_REPO_DIR:?VC_REPO_DIR не задан; переустановите scripts/prod/install.sh}"
REPO=$VC_REPO_DIR
LOG=${VC_WATCHDOG_LOG:-/var/log/voicechat-watchdog.log}
LOCK=${VC_DEPLOY_LOCK:-/var/lock/voicechat-deploy.lock}
PROJECT=${VC_COMPOSE_PROJECT:-voiceaichat}
RECHECK=${VC_WATCHDOG_RECHECK_SECONDS:-5}

[[ -e "$REPO/.deploy-paused" ]] && exit 0

# Тот же lock, что у deploy.sh: пока деплой идёт, вмешиваться нельзя — контейнер
# законно находится в промежуточном состоянии.
exec 9>"$LOCK"
flock -n 9 || exit 0

# Only the service container counts. The Core image carries the compose project and service
# labels, so every `docker run` from it (component token rotation starts one per component)
# matches them too and is `created` for a moment; `oneoff=False` is set by compose on the
# service container alone.
core() {
  docker ps -a \
    --filter "label=com.docker.compose.project=$PROJECT" \
    --filter 'label=com.docker.compose.service=voicechat' \
    --filter 'label=com.docker.compose.oneoff=False' \
    --format '{{.ID}} {{.State}}' | head -1
}

seen=$(core)
case "${seen#* }" in
  running) exit 0 ;;
  created) reason='контейнер в created — деплой оборвался до старта' ;;
  '') reason='контейнера нет — деплой оборвался после удаления старого' ;;
  *) exit 0 ;; # exited/paused/dead — намеренная остановка, не трогаем
esac
# A state that does not survive a few seconds is a container on its way up or down.
sleep "$RECHECK"
[[ $(core) == "$seen" ]] || exit 0

# Start what the deployment left behind and nothing else: no build, no recreation of running
# services, no other services. A watchdog run must never stop a healthy container.
printf '[%s] %s → docker compose up -d --no-build --no-recreate --no-deps voicechat\n' "$(date -Is)" "$reason" >>"$LOG"
cd "$REPO"
docker compose up -d --no-build --no-recreate --no-deps voicechat >>"$LOG" 2>&1 || printf '[%s] подъём не удался\n' "$(date -Is)" >>"$LOG"
printf '[%s] после подъёма: %s\n' "$(date -Is)" \
  "$(curl -fsS -m 5 "${VC_HEALTH_URL:-http://127.0.0.1:8787/api/health}" 2>&1 || echo 'health недоступен')" >>"$LOG"
