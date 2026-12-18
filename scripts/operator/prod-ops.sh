#!/bin/bash
# Production operations for the operator mode. Installed on the production host as
# /usr/local/lib/voicechat/prod-ops.sh; Core runs it through the host's machine agent with
# validated arguments only. Every answer is one JSON line; logs and query output are redacted.
#
#   prod-ops.sh disk                       # root filesystem usage and Docker image size
#   prod-ops.sh containers                 # name, image, status of the compose project
#   prod-ops.sh logs <service> <lines>     # last lines (≤ 300) of one service, without secrets
#   prod-ops.sh query <name>               # one of the fixed read-only queries below
#   prod-ops.sh switch <service> <image>   # pin a service image in the newest release override and recreate it
#   prod-ops.sh tokens <days>              # component tokens expiring within <days> (dry run) and the last nightly renewal
set -u
PROJECT=${VC_COMPOSE_PROJECT:-voiceaichat}
OVERRIDES=/etc/voicechat/release-overrides
ENV_FILE=/etc/voicechat/production.env
BACKUPS=/root/backups
SERVICE='^[a-z][a-z0-9-]{1,40}$'
IMAGE='^ghcr\.io/sislex/[a-z0-9._-]+:[A-Za-z0-9._-]{1,128}$'

json() { python3 -c 'import json,sys; print(json.dumps(dict(zip(sys.argv[1::2], sys.argv[2::2]))))' "$@"; }
redact() {
  sed -E 's/(gh[pousr]_|github_pat_|sk-[a-z]*-?)[A-Za-z0-9_-]{16,}/<hidden>/g; s/Bearer +[A-Za-z0-9._~+\/=-]{8,}/Bearer <hidden>/g;
    s/(Bearer|token|secret|password|api[_-]?key)(["'"'"' ]*[=:]["'"'"' ]*)[^ "'"'"',;]{8,}/\1\2<hidden>/Ig;
    s#(postgres(ql)?://[^:/ ]+:)[^@ ]+@#\1<hidden>@#g; s/vcagent:[A-Za-z0-9._-]+/vcagent:<hidden>/g'
}
container() { echo "$PROJECT-$1-1"; }

case "${1:-}" in
  disk)
    images=$(docker system df --format '{{if eq .Type "Images"}}{{.Size}}{{end}}' 2>/dev/null) || images=''
    python3 -c '
import json, shutil, sys
try:
    usage = shutil.disk_usage("/")
except OSError as exc:
    print(json.dumps({"error": "disk_measurement_failed", "path": "/", "errno": exc.errno}))
    sys.exit(1)
print(json.dumps({"freeBytes": usage.free, "usedBytes": usage.used, "dockerImagesSize": sys.argv[1].strip() or None}))
' "$images" ;;
  containers)
    rows=$(docker ps -a --filter "label=com.docker.compose.project=$PROJECT" --format '{{.Label "com.docker.compose.service"}}\t{{.Image}}\t{{.Status}}' | sort)
    json containers "$rows" ;;
  logs)
    service=${2:-}; lines=${3:-100}
    [[ $service =~ $SERVICE && $lines =~ ^[0-9]{1,3}$ ]] || { json error invalid_arguments; exit 2; }
    (( lines > 300 )) && lines=300
    docker inspect "$(container "$service")" >/dev/null 2>&1 || { json error unknown_service; exit 2; }
    json service "$service" log "$(docker logs --tail "$lines" "$(container "$service")" 2>&1 | redact | cut -c1-400)" ;;
  query)
    case "${2:-}" in
      db-size) sql="select pg_size_pretty(pg_database_size(current_database())) as size" ;;
      table-sizes) sql="select relname as table, pg_size_pretty(pg_total_relation_size(relid)) as size, n_live_tup as rows from pg_stat_user_tables order by pg_total_relation_size(relid) desc limit 25" ;;
      connections) sql="select state, count(*) from pg_stat_activity where datname = current_database() group by state order by 2 desc" ;;
      long-queries) sql="select pid, state, now() - query_start as duration, left(query, 160) as query from pg_stat_activity where datname = current_database() and state <> 'idle' and query_start < now() - interval '30 seconds' order by query_start" ;;
      locks) sql="select l.mode, l.granted, c.relname, a.pid, left(a.query, 120) as query from pg_locks l left join pg_class c on c.oid = l.relation join pg_stat_activity a on a.pid = l.pid where a.datname = current_database() and not l.granted" ;;
      *) json error unknown_query known "db-size table-sizes connections long-queries locks"; exit 2 ;;
    esac
    out=$(docker exec -i -e PGOPTIONS='-c default_transaction_read_only=on -c statement_timeout=15000' "$(container postgres)" \
      sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -A -F " | " -P footer=off' <<<"$sql" 2>&1 | redact | head -60)
    json query "$2" result "$out" ;;
  switch)
    service=${2:-}; image=${3:-}
    [[ $service =~ $SERVICE && $image =~ $IMAGE ]] || { json error invalid_arguments; exit 2; }
    override=$(ls -t "$OVERRIDES"/release-*.yml 2>/dev/null | head -1)
    [[ -n $override ]] || { json error no_release_override; exit 3; }
    grep -q "^  $service:\$" "$override" || { json error service_not_in_override; exit 3; }
    docker pull -q "$image" >/dev/null 2>&1 || docker image inspect "$image" >/dev/null 2>&1 || { json error image_unavailable; exit 3; }
    mkdir -p "$BACKUPS"; backup="$BACKUPS/$(basename "$override").bak-$(date +%Y%m%d-%H%M%S)"
    cp -p "$override" "$backup"
    previous=$(python3 - "$override" "$service" "$image" <<'PY'
import re, sys
path, service, image = sys.argv[1:]
lines = open(path).read().split('\n')
inside, previous = False, ''
for i, line in enumerate(lines):
    if re.match(r'^  [A-Za-z0-9_-]+:\s*$', line): inside = line.strip() == service + ':'
    elif inside and re.match(r'^    image:', line):
        previous = line.split(':', 1)[1].strip().strip('"')
        lines[i] = '    image: "%s"' % image
        break
open(path, 'w').write('\n'.join(lines))
print(previous)
PY
)
    [[ -n $previous ]] || { cp -p "$backup" "$override"; json error image_line_not_found; exit 3; }
    c=$(container "$service")
    wd=$(docker inspect "$c" --format '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' 2>/dev/null)
    files=$(docker inspect "$c" --format '{{index .Config.Labels "com.docker.compose.project.config_files"}}' 2>/dev/null)
    [[ -n $wd && -n $files ]] || { cp -p "$backup" "$override"; json error service_not_running; exit 3; }
    args=(); IFS=, read -ra list <<<"$files"; for f in "${list[@]}"; do args+=(-f "$f"); done
    out=$(cd "$wd" && set -a && . "$ENV_FILE" && set +a && docker compose -p "$PROJECT" "${args[@]}" up -d --no-deps --pull never "$service" 2>&1 | tail -3 | redact)
    sleep 5
    json service "$service" previous "$previous" image "$(docker inspect "$c" --format '{{.Config.Image}}' 2>/dev/null)" \
      status "$(docker inspect "$c" --format '{{.State.Status}}' 2>/dev/null)" backup "$backup" compose "$out" ;;
  tokens)
    days=${2:-14}
    [[ $days =~ ^[0-9]{1,2}$ ]] || { json error invalid_arguments; exit 2; }
    out=$(bash /usr/local/lib/voicechat/component-rotation.sh --dry-run --days "$days" 2>&1 | grep -E '^(would_renew|FAIL|skip)' | redact | head -40)
    last=$(systemctl show voicechat-component-rotation.service -p Result -p ExecMainExitTimestamp --no-pager 2>/dev/null | tr '\n' ' ')
    next=$(systemctl show voicechat-component-rotation.timer -p NextElapseUSecRealtime --no-pager 2>/dev/null)
    json days "$days" expiring "${out:-none}" lastRun "$last" nextRun "$next" ;;
  *) json error usage; exit 2 ;;
esac
