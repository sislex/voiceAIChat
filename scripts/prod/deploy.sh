#!/usr/bin/env bash
# Деплой прода. Запускать на прод-хосте: `voicechat-deploy` (после scripts/prod/install.sh).
#
# Ключевое свойство — деплой переживает смерть родителя. Команда, пришедшая через
# канал «модель → сервер → агент» (MCP remote bash) или через ssh, живёт ограниченное
# время: агент убивает её SIGKILL по timeoutMs (по умолчанию 120 с, максимум 300 с),
# а ssh шлёт SIGHUP при обрыве. `docker compose up -d --build` за этот лимит не
# успевает, и убийство приходит в самую опасную точку: старый контейнер уже удалён,
# новый ещё не запущен → прод лежит, снаружи 502 от Caddy (инцидент 2026-07-30).
# Поэтому скрипт сразу перезапускает себя через setsid/nohup и возвращает управление:
# что бы ни случилось с каналом, деплой доходит до конца.

set -Eeuo pipefail

if [[ -z ${VC_REPO_DIR:-} && -r /etc/voicechat/production.env ]]; then
  source /etc/voicechat/production.env
fi
: "${VC_REPO_DIR:?VC_REPO_DIR не задан; переустановите scripts/prod/install.sh}"
REPO=$VC_REPO_DIR
LOG=${VC_DEPLOY_LOG:-/var/log/voicechat-deploy.log}
LOCK=${VC_DEPLOY_LOCK:-/var/lock/voicechat-deploy.lock}
HEALTH_URL=${VC_HEALTH_URL:-http://127.0.0.1:8787/api/health}
HEALTH_TRIES=${VC_HEALTH_TRIES:-60}   # × 5 с = до 5 минут на подъём

log() { printf '[%s] %s\n' "$(date -Is)" "$*"; }
# GitHub connections from production drop for minutes at a time; retry network git
# operations instead of failing the release before any service is switched.
git_network() {
  local attempt output status
  for attempt in 1 2 3 4; do
    status=0; output=$(git "$@" 2>&1) || status=$?
    if (( status == 0 )); then [[ -z $output ]] || printf '%s\n' "$output"; return 0; fi
    printf '%s\n' "$output" >&2
    grep -qiE 'timed out|failed to connect|recv failure|could not resolve host|connection reset|early eof|remote end hung up' <<<"$output" || return $status
    (( attempt < 4 )) || return $status
    log "git $1: сетевой сбой, повтор $((attempt + 1))/4 через 20 с"
    sleep 20
  done
}

cleanup_old_releases() {
  local keep=${VC_KEEP_RELEASES:-3}
  [[ $keep =~ ^(0|[1-9][0-9]*)$ ]] || { log "release cleanup skipped: invalid VC_KEEP_RELEASES=$keep"; return 0; }
  (( keep > 0 )) || { log 'release cleanup disabled by VC_KEEP_RELEASES=0'; return 0; }
  # VC_RETENTION_DRY_RUN=1 logs the plan without removing anything (first run on a new host).
  # Owner images (GHCR, local Kanban) are removed only with VC_PRUNE_OWNER_IMAGES=1.
  local dry=${VC_RETENTION_DRY_RUN:-0}
  local root=/opt/voicechat/releases
  local before after plan directory images image image_ok in_use releases_ok=1
  before=$(df -Pk / | awk 'NR==2 {print $4}')
  in_use=$(mktemp)
  # Every container counts, stopped ones too: their images are rollback material.
  docker ps -a --format '{{.Image}}' >"$in_use" || { log 'release cleanup skipped: container list failed'; rm -f "$in_use"; return 0; }
  if ! plan=$(docker image ls --format '{{.Repository}}:{{.Tag}}' |
    python3 "$REPO/scripts/prod/release_retention.py" \
      --root "$root" --keep "$keep" --current "$REPO" \
      --production-env /etc/voicechat/production.env \
      --operations "$OPERATION_ROOT" \
      --rollback "${VC_ROLLBACK_REPO_DIR:-}" \
      --compose-file "${COMPOSE_FILE:-}" \
      --in-use "$in_use"); then
    rm -f "$in_use"
    log 'release cleanup skipped: retention plan failed'
    return 0
  fi
  rm -f "$in_use"
  while IFS='|' read -r directory images; do
    [[ -n $directory ]] || continue
    [[ $directory =~ ^[0-9]+\.[0-9]+\.[0-9]+-[a-f0-9]{8,40}$ ]] || { log 'release cleanup skipped invalid directory'; releases_ok=0; continue; }
    if [[ $dry == 1 ]]; then log "dry run: would remove release $root/$directory${images:+ and Core images $images}"; continue; fi
    image_ok=1
    for image in $images; do
      if docker image rm "$image"; then
        log "removed old Core image $image"
      else
        log "kept release $directory: Core image $image is still in use or removal failed"
        image_ok=0
        break
      fi
    done
    (( image_ok )) || { releases_ok=0; continue; }
    if [[ -d $root/$directory && ! -L $root/$directory ]] && delivery_authority verify; then
      if rm -r -- "$root/$directory"; then
        log "removed old release directory $root/$directory"
      else
        log "could not remove old release directory $root/$directory"
        releases_ok=0
      fi
    fi
  done < <(python3 -c 'import json,sys; [print(x["directory"]+"|"+" ".join(x["images"])) for x in json.load(sys.stdin)["releases"]]' <<<"$plan")
  # Owner image tags (GHCR and local Kanban) that no kept checkout, Compose override or container
  # names. The plan assumed the releases above are gone; if one stayed, its images stay too.
  if (( releases_ok )); then
    while IFS= read -r image; do
      [[ -n $image ]] || continue
      # Opt-in: the plan is logged until the operator has reviewed it once (VC_PRUNE_OWNER_IMAGES=1).
      if [[ $dry == 1 || ${VC_PRUNE_OWNER_IMAGES:-0} != 1 ]]; then log "plan only (VC_PRUNE_OWNER_IMAGES=1 removes): would remove unused owner image $image"; continue; fi
      if docker image rm "$image"; then log "removed unused owner image $image"; else log "kept owner image $image: still in use or removal failed"; fi
    done < <(python3 -c 'import json,sys; [print(x) for x in json.load(sys.stdin)["ownerImages"]]' <<<"$plan")
  else
    log 'owner image cleanup skipped: an old release directory was kept'
  fi
  if [[ $dry == 1 ]]; then log 'dry run: build cache and dangling images left as is'; return 0; fi
  docker builder prune -f || log 'Docker build cache cleanup failed'
  docker image prune -f || log 'Docker dangling image cleanup failed'
  after=$(df -Pk / | awk 'NR==2 {print $4}')
  log "release cleanup freed $(( (after - before) / 1024 )) MiB; available $(( after / 1024 )) MiB"
}

# Optional control-plane contract. Plain invocations retain the legacy launcher.
operation_id=
expected_commit=
operation_command=deploy
delivery_fence=
delivery_fence_hash=
while (( $# )); do
  case "$1" in
    --operation-id) operation_id=${2:?}; shift 2 ;;
    --expected-commit) expected_commit=${2:?}; shift 2 ;;
    --status-operation) operation_id=${2:?}; operation_command=status; shift 2 ;;
    --reconcile-operation) operation_id=${2:?}; operation_command=reconcile; shift 2 ;;
    --delivery-fence) delivery_fence=${2:?}; shift 2 ;;
    --delivery-fence-sha256) delivery_fence_hash=${2:?}; shift 2 ;;
    --release-version) export VC_RELEASE_VERSION=$2; shift 2 ;;
    --release-version-source) export VC_RELEASE_VERSION_SOURCE=$2; shift 2 ;;
    *) echo 'Unknown deployment argument' >&2; exit 64 ;;
  esac
done
if [[ -n $operation_id || -n $expected_commit ]]; then
  [[ $operation_id =~ ^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$ ]] || exit 64
  if [[ $operation_command == deploy ]]; then
    [[ $expected_commit =~ ^[a-f0-9]{40}$ ]] || exit 64
  fi
fi
export VC_RELEASE_VERSION_SOURCE=${VC_RELEASE_VERSION_SOURCE:-${VC_RELEASE_VERSION:+explicit}}
OPERATION_ROOT=${VC_DEPLOY_OPERATIONS:-/var/lib/voicechat/deploy-operations}

# The trusted broker supplies this private, immutable envelope. It binds the
# exact source transition to live authority; candidate source supplies no command.
# Keep verification embedded in the frozen launcher, including after git pull.
delivery_authority() {
  [[ -n $delivery_fence ]] || { [[ -z $delivery_fence_hash ]]; return; }
  python3 - "$delivery_fence" "$delivery_fence_hash" "$operation_id" "$expected_commit" "$operation_command" "$1" <<'FENCE_PYTHON'
import hashlib,json,os,pathlib,re,stat,subprocess,sys,time
try:
 path,pinned,ident,expected,action,mode=sys.argv[1:]
 p=pathlib.Path(path)
 assert p.is_absolute() and p.resolve()==p
 for item in (p,*p.parents):
  s=item.lstat()
  assert s.st_uid in (0,os.geteuid()) and not s.st_mode & 0o022
  assert stat.S_ISREG(s.st_mode) if item==p else stat.S_ISDIR(s.st_mode)
 assert p.stat().st_size<=16384 and not p.stat().st_mode & 0o077
 raw=p.read_bytes(); fingerprint=hashlib.sha256(raw).hexdigest()
 assert not pinned or pinned==fingerprint
 value=json.loads(raw)
 assert set(value)=={'schemaVersion','expectedCommit','expectedPreviousCommit','lease','verifyLeaseCommand','environment'}
 assert value['schemaVersion']==1
 assert all(isinstance(value[k],str) and re.fullmatch('[a-f0-9]{40}',value[k]) for k in ('expectedCommit','expectedPreviousCommit'))
 assert action=='reconcile' or value['expectedCommit']==expected
 lease=value['lease']
 assert set(lease)=={'id','epoch','leaseId','expiresAt','action','runId','environment','releaseSetId','manifestHash'}
 assert lease['id']==ident and lease['action']==action
 assert type(lease['epoch']) is int and lease['epoch']>0
 assert type(lease['expiresAt']) is int and lease['expiresAt']>int(time.time()*1000)
 assert lease['environment'] in ('staging','production')
 assert all(isinstance(lease[k],str) and re.fullmatch('[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}',lease[k]) for k in ('id','leaseId','runId','releaseSetId'))
 assert isinstance(lease['manifestHash'],str) and re.fullmatch('[a-f0-9]{64}',lease['manifestHash'])
 command=value['verifyLeaseCommand']; environment=value['environment']
 assert isinstance(command,list) and 1<=len(command)<=20 and all(isinstance(x,str) and 0<len(x)<=4096 for x in command)
 assert pathlib.Path(command[0]).is_absolute()
 assert isinstance(environment,dict) and set(environment)<= {'PATH','HOME','DELIVERY_CONTROL_URL','DELIVERY_RELEASE_VERIFIER_TOKEN_FILE'}
 assert all(isinstance(v,str) and len(v)<=4096 for v in environment.values())
 if mode=='identity':
  print(json.dumps({'expectedCommit':value['expectedCommit'],'expectedPreviousCommit':value['expectedPreviousCommit'],
   **{k:lease[k] for k in ('runId','environment','releaseSetId','manifestHash')}}))
 elif mode=='previous': print(value['expectedPreviousCommit'])
 else:
  result=subprocess.run(command,input=json.dumps(lease).encode(),stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,
   env=environment,timeout=10,check=True)
  assert len(result.stdout)<=4096
  receipt=json.loads(result.stdout)
  assert isinstance(receipt,dict) and set(receipt)=={'valid','epoch','leaseId'}
  assert receipt['valid'] is True and type(receipt['epoch']) is int
  assert receipt['epoch']==lease['epoch'] and receipt['leaseId']==lease['leaseId']
  assert lease['expiresAt']>int(time.time()*1000)
  if mode=='pin': print(fingerprint)
except Exception:
 print('delivery_authority_rejected',file=sys.stderr);sys.exit(76)
FENCE_PYTHON
}

# Every Docker invocation, including a detached child's mutations, checks live
# authority. The original host flock remains held by this launcher and Docker.
docker() { delivery_authority verify && command docker "$@"; }
# Compose with profiles and modes derived from VC_APPLICATIONS. The adapter comes from the checkout
# being deployed: this script also runs as an installed copy (/usr/local/bin, /usr/local/lib), where a
# neighbouring compose_env.py is stale. The derived variables are exported in a subshell and Compose
# still runs through the fenced docker() above.
COMPOSE_ENV="$REPO/scripts/prod/compose_env.py"
app_compose() {
  (
    secret_keys=$(python3 "$COMPOSE_ENV" secret-keys) || exit $?
    while IFS= read -r key; do [[ -z $key ]] || unset "$key"; done <<<"$secret_keys"
    settings=$(python3 "$COMPOSE_ENV" applications) || exit $?
    while IFS= read -r line; do [[ -n $line ]] && export "$line"; done <<<"$settings"
    docker compose "$@"
  )
}

# Embedded in the content-addressed shell copy: git pull cannot replace journal
# code midway through a detached operation. No credential or raw health body is stored.
operation_record() {
  python3 - "$OPERATION_ROOT" "$operation_id" "$1" "$expected_commit" "$REPO" \
    "${VC_RELEASE_VERSION-}" "${VC_RELEASE_VERSION_SOURCE-}" "$$" "${2-}" "$HEALTH_URL" "$LOCK" "$fence_identity" "$delivery_fence_hash" <<'PYTHON'
import fcntl,json,os,pathlib,re,sys,tempfile,time
root,ident,action,expected,repo,version,source,pid,value,health,host_lock,fence_identity,fence_hash=sys.argv[1:]
root=pathlib.Path(root)
if not root.is_absolute() or root.resolve()!=root: raise SystemExit('operation_path_not_canonical')
if action!='status': root.mkdir(mode=0o700,parents=True,exist_ok=True)
st=root.stat()
if st.st_uid!=os.geteuid() or st.st_mode & 0o077: raise SystemExit('operation_directory_not_private')
path=root/(ident+'.json')
def read(p):
 if p.is_symlink(): raise SystemExit('operation_symlink_rejected')
 return json.loads(p.read_text())
def output(v): print(json.dumps(v,separators=(',',':')))
if action=='status': output(read(path)); sys.exit(0)
# The release manager needs a definitive pre-switch result. Leave Compose
# detached so replacing the server cannot interrupt the host deployment.
if action=='wait-preparation':
 deadline=time.monotonic()+900
 while True:
  current=read(path)
  if current.get('phase')=='deploying': sys.exit(0)
  if current['state']=='failed':
   print('VC_DEPLOY_FAILED_BEFORE_SWITCH',flush=True)
   sys.exit(78)
  if time.monotonic()>=deadline: raise SystemExit('deployment_preparation_unknown')
  time.sleep(1)
lock=root/'.lock'
fd=os.open(lock,os.O_CREAT|os.O_RDWR|os.O_NOFOLLOW,0o600)
with os.fdopen(fd,'r+') as guard:
 fcntl.flock(guard,fcntl.LOCK_EX)
 request={'expectedCommit':expected,'repository':repo,'version':version,'versionSource':source,'healthUrl':health,'hostLock':host_lock}
 if fence_identity: request.update(delivery=json.loads(fence_identity),deliveryFenceSha256=fence_hash)
 record=read(path) if path.exists() else None
 if action=='reserve':
  if record:
   if record['request']!=request: raise SystemExit('operation_identity_conflict')
   output(record);sys.exit(10)
  for other in root.glob('*.json'):
   if read(other)['state'] in ('accepted','running','uncertain'): raise SystemExit('unreconciled_operation_exists')
  record={'schemaVersion':1,'operationId':ident,'request':request,'state':'accepted','createdAt':int(time.time()*1000)}
 elif not record: raise SystemExit('operation_not_found')
 elif action=='start':
  if record['state']!='accepted' or record['request']!=request: raise SystemExit('operation_start_conflict')
  record.update(state='running',pid=int(pid),phase='preparing')
 elif action=='phase':
  if record['state']!='running' or record.get('pid')!=int(pid): raise SystemExit('operation_owner_changed')
  record.update(phase='deploying',previousCommit=value or None)
 elif action=='composed':
  if record['state']!='running' or record.get('pid')!=int(pid): raise SystemExit('operation_owner_changed')
  record['composeCompleted']=True
 elif action=='compose-failed':
  if record['state']!='running' or record.get('pid')!=int(pid): raise SystemExit('operation_owner_changed')
  record['exitCode']=int(value)
 elif action=='finish':
  if record['state'] not in ('accepted','running'): raise SystemExit('operation_terminal')
  code=int(value)
  if code==0 and record.get('phase')=='deploying': record['observedCommit']=expected
  record.update(state=('succeeded' if code==0 else 'uncertain') if record.get('phase')=='deploying' else 'failed',exitCode=code)
 elif action=='reconcile':
  if any(record['request'][k]!=request[k] for k in ('repository','healthUrl','hostLock')): raise SystemExit('operation_environment_changed')
  if record['request'].get('delivery')!=request.get('delivery'): raise SystemExit('operation_delivery_identity_changed')
  if record['state'] not in ('accepted','running','uncertain'): output(record);sys.exit(0)
  failed_at_previous=record.get('exitCode',0)!=0 and value and value==record.get('previousCommit')
  if record.get('phase')=='deploying' and not record.get('composeCompleted') and not failed_at_previous:
   raise SystemExit('deployment_command_completion_unknown')
  if failed_at_previous: record['state']='recovered'
  elif value==record['request']['expectedCommit']: record['state']='succeeded'
  elif value and value==record.get('previousCommit'): record['state']='recovered'
  else: raise SystemExit('observed_commit_does_not_resolve_operation')
  record.update(observedCommit=value,reconciled=True)
 else: raise SystemExit('operation_action_invalid')
 record['updatedAt']=int(time.time()*1000)
 fd,temp=tempfile.mkstemp(prefix='.write-',dir=root)
 try:
  with os.fdopen(fd,'w') as stream:
   json.dump(record,stream);stream.flush();os.fsync(stream.fileno())
  os.replace(temp,path)
  directory=os.open(root,os.O_RDONLY)
  try: os.fsync(directory)
  finally: os.close(directory)
 finally:
  if os.path.exists(temp): os.unlink(temp)
 output(record)
PYTHON
}
observed_commit() {
  curl -fsS -m 5 "$HEALTH_URL" | python3 -c 'import json,re,sys; h=json.load(sys.stdin); c=h.get("application",{}).get("commit",""); assert h.get("ok") is True and h.get("application",{}).get("applicationId")=="core" and re.fullmatch("[a-f0-9]{40}",c); print(c)'
}
if [[ ${VC_DEPLOY_CHILD:-} == 1 && -n $operation_id ]]; then
  trap 'code=$?; trap - EXIT; operation_record finish "$code" >/dev/null || true; exit "$code"' EXIT
fi
fence_identity=
if [[ -n $delivery_fence ]]; then
  [[ -n $operation_id && $operation_command != status ]] || exit 64
  if [[ ${VC_DEPLOY_CHILD:-} == 1 ]]; then
    [[ $delivery_fence_hash =~ ^[a-f0-9]{64}$ ]] || exit 64
    delivery_authority verify
  else
    delivery_fence_hash=$(delivery_authority pin)
  fi
  fence_identity=$(delivery_authority identity)
elif [[ -n $delivery_fence_hash ]]; then exit 64
fi

if [[ $operation_command == status ]]; then operation_record status; exit; fi
if [[ $operation_command == reconcile ]]; then
  exec 9>"$LOCK"
  flock -n 9 || { echo 'Deployment still owns the host lock' >&2; exit 75; }
  cd "$REPO"
  observed=$(observed_commit)
  app_compose exec -T voicechat node /app/scripts/component-readiness.mjs >/dev/null
  operation_record reconcile "$observed"
  exit
fi

# Reserve idempotency before detaching. A lost launch response cannot start twice.
if [[ ${VC_DEPLOY_CHILD:-} != 1 ]]; then
  if [[ -n $operation_id ]]; then
    if operation_record reserve; then :; else
      code=$?; [[ $code == 10 ]] && exit 0; exit "$code"
    fi
  fi
  release_version=${VC_RELEASE_VERSION-}
  release_version_source=${VC_RELEASE_VERSION_SOURCE:-${release_version:+explicit}}
  launch_args=(--release-version "$release_version" --release-version-source "$release_version_source")
  [[ -z $operation_id ]] || launch_args+=(--operation-id "$operation_id" --expected-commit "$expected_commit")
  [[ -z $delivery_fence ]] || launch_args+=(--delivery-fence "$delivery_fence" --delivery-fence-sha256 "$delivery_fence_hash")
  VC_DEPLOY_CHILD=1 setsid nohup "$0" "${launch_args[@]}" >>"$LOG" 2>&1 </dev/null &
  if [[ -n $operation_id && ${VC_WAIT_DEPLOY_PREPARATION:-} == 1 ]]; then
    operation_record wait-preparation
  elif [[ -z $operation_id ]]; then
    printf 'Deployment started (pid %s). Log: %s; health: %s\n' "$!" "$LOG" "$HEALTH_URL"
  fi
  exit 0
fi
if [[ -n $operation_id ]]; then
  trap 'code=$?; trap - EXIT; operation_record finish "$code" >/dev/null || true; exit "$code"' EXIT
fi

# Второй проход — собственно деплой. Блокировка на дескрипторе: если процесс убьют,
# fd закроется и lock освободится сам (важно — деплой тут убивают регулярно).
exec 9>"$LOCK"
if ! flock -n 9; then
  log 'другой деплой уже идёт — выходим'
  [[ -z $operation_id ]] || exit 75
  exit 0
fi

[[ -z $operation_id ]] || operation_record start >/dev/null
cd "$REPO"
delivery_authority verify
if [[ -n $delivery_fence ]]; then
  [[ $(observed_commit) == "$(delivery_authority previous)" ]] || {
    log 'Expected previous runtime does not match under the deployment lock'; exit 65;
  }
fi
log "=== деплой начат, HEAD $(git rev-parse --short HEAD) ==="

delivery_authority verify
if [[ -n $expected_commit && -n ${VC_RELEASE_VERSION:-} ]]; then
  # The release manager supplies both identities. Unrelated historical tags
  # must not block this pinned deployment or be overwritten to make it pass.
  log 'git pull --no-tags --ff-only for the pinned release'
  git_network pull --no-tags --ff-only
else
  log 'git pull --ff-only and git fetch --tags for release metadata'
  git_network pull --ff-only
  delivery_authority verify
  git_network fetch --tags origin
fi
log "HEAD после pull: $(git rev-parse --short HEAD)"

if [[ -n $expected_commit ]]; then
  checkout_state=$(git status --porcelain --untracked-files=all)
  [[ $(git rev-parse HEAD) == "$expected_commit" && -z $checkout_state ]] || {
    log 'Expected clean commit does not match checkout; runtime unchanged'; exit 65;
  }
  previous=$(observed_commit) || { log 'Exact previous runtime is required'; exit 65; }
  if [[ -n $delivery_fence ]]; then
    [[ $previous == "$(delivery_authority previous)" ]] || exit 65
  fi
fi

# Метаданные именно того коммита, из которого сейчас собирается приложение.
export VC_RELEASE_COMMIT=$(git rev-parse --short=12 HEAD)
release_tag=$(git tag --points-at HEAD --list 'v*' | grep -E "^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$" | sort -V | awk 'END { print }' || true)
# Защищённая публикация передаёт каноническую версию release-ветки. Для обычного
# деплоя источником служит строгий тег текущего HEAD; без обоих версия неизвестна.
if [[ -n ${VC_RELEASE_VERSION:-} ]]; then
  release_version_source=${VC_RELEASE_VERSION_SOURCE:-explicit}
else
  export VC_RELEASE_VERSION=${release_tag:+${release_tag#v}}
  release_version_source=${release_tag:+git-tag}
  release_version_source=${release_version_source:-none}
fi
# Read release-owned API/data metadata without deriving it from the operator environment.
export VC_APPLICATION_VERSION=$VC_RELEASE_VERSION
VC_APPLICATION_COMMIT=$(git rev-parse HEAD)
VC_APPLICATION_API_VERSION=$(python3 -c 'import json; print(json.load(open("apps/server/release.json"))["apiVersion"])')
VC_APPLICATION_DATA_VERSION=$(python3 -c 'import json; print(json.load(open("apps/server/release.json"))["dataVersion"])')
export VC_APPLICATION_COMMIT VC_APPLICATION_API_VERSION VC_APPLICATION_DATA_VERSION
task_ref=$(git log -1 --pretty=%s | grep -Eio 'chat(ai)?[-[:space:]]*[0-9]+' | grep -Eo '[0-9]+' | head -1 || true)
export VC_RELEASE_TASK=${task_ref:+chat-$task_ref}
log "метаданные релиза: version=${VC_RELEASE_VERSION:-нет} commit=$VC_RELEASE_COMMIT task=${VC_RELEASE_TASK:-нет} source=$release_version_source"

# Канонический серверный том не зависит от Compose project name. До первого
# пересоздания безопасно переносим единственный прежний Compose-том vc-data.
data_volume=${VC_DATA_VOLUME:-voicechat-server-data}
backup_volume=${VC_DATA_BACKUP_VOLUME:-voicechat-server-data-backups}
files_image=${VC_DATA_FILES_IMAGE:-alpine:3.20}
sqlite_image=${VC_DATA_SQLITE_IMAGE:-python:3.12-alpine}

volume_nonempty() {
  docker run --rm -v "$1:/data:ro" "$files_image" sh -eu -c \
    'test -n "$(find /data -mindepth 1 -maxdepth 1 -print -quit)"'
}

# With Postgres (VC_DB_URL in the checkout .env) the volume keeps session.secret and file
# data only; the legacy SQLite voicechat.db is no longer required.
postgres_configured() {
  [[ -n ${VC_DB_URL:-} ]] || grep -Eq '^VC_DB_URL=.+' "$REPO/.env" 2>/dev/null
}

validate_data_volume() {
  local require_sqlite=1
  postgres_configured && require_sqlite=0
  docker run --rm -e "VC_DATA_REQUIRES_SQLITE=$require_sqlite" -v "$1:/data:ro" "$sqlite_image" python3 -c \
    'import os,sqlite3,stat
db="/data/voicechat.db"
secret="/data/session.secret"
requires_sqlite=os.environ.get("VC_DATA_REQUIRES_SQLITE")=="1"
for path in ((db,secret) if requires_sqlite else (secret,)):
 item=os.stat(path)
 assert stat.S_ISREG(item.st_mode), f"{path} is not a regular file"
 assert item.st_size > 0, f"{path} is empty"
if requires_sqlite:
 connection=sqlite3.connect(f"file:{db}?mode=ro",uri=True)
 result=connection.execute("PRAGMA integrity_check").fetchone()
 connection.close()
 assert result and result[0]=="ok", f"voicechat.db integrity_check: {result}"'
}

migration_error() {
  log "!!! миграция серверных данных: $*" >&2
  exit 1
}

if [[ -n $delivery_fence ]]; then
  delivery_authority verify
  operation_record phase "$previous" >/dev/null
fi
log "проверяем постоянный том серверных данных $data_volume"
docker volume create "$data_volume" >/dev/null ||
  migration_error "не удалось создать или открыть постоянный том"

if volume_nonempty "$data_volume"; then
  validate_data_volume "$data_volume" ||
    migration_error "постоянный том непуст, но не содержит корректный комплект данных (session.secret; voicechat.db без Postgres)"
  log 'постоянный том уже содержит корректные данные; миграция не требуется'
else
  volume_status=$?
  (( volume_status == 1 )) ||
    migration_error "не удалось проверить содержимое постоянного тома"
  legacy_output=$(docker volume ls --filter label=com.docker.compose.volume=vc-data --format '{{.Name}}') ||
    migration_error "не удалось получить список прежних Compose-томов"
  legacy_volumes=()
  while IFS= read -r volume; do
    [[ -n $volume ]] && legacy_volumes+=("$volume")
  done <<<"$legacy_output"

  nonempty_legacy=()
  for volume in "${legacy_volumes[@]}"; do
    [[ -n $volume && $volume != "$data_volume" ]] || continue
    if volume_nonempty "$volume"; then
      nonempty_legacy+=("$volume")
    else
      volume_status=$?
      (( volume_status == 1 )) ||
        migration_error "не удалось проверить содержимое прежнего тома $volume"
    fi
  done

  if (( ${#nonempty_legacy[@]} > 1 )); then
    migration_error "найдено несколько непустых прежних томов: ${nonempty_legacy[*]}"
  elif (( ${#nonempty_legacy[@]} == 0 )); then
    log 'прежние данные не найдены; разрешена чистая установка'
  else
    source_volume=${nonempty_legacy[0]}
    validate_data_volume "$source_volume" ||
      migration_error "прежний том $source_volume неполон или повреждён"

    docker volume create "$backup_volume" >/dev/null ||
      migration_error "не удалось создать том резервных копий"
    backup_id="$(date -u +%Y%m%dT%H%M%SZ)-$source_volume"
    docker run --rm -v "$source_volume:/source:ro" -v "$backup_volume:/backup" "$files_image" sh -eu -c \
      'mkdir "/backup/$1" && tar -C /source -czf "/backup/$1/data.tar.gz" . && tar -tzf "/backup/$1/data.tar.gz" >/dev/null' sh "$backup_id" ||
      migration_error "не удалось создать и проверить резервную копию $backup_id"
    log "резервная копия сохранена как $backup_volume/$backup_id/data.tar.gz"

    docker run --rm -v "$source_volume:/source:ro" -v "$data_volume:/target" "$files_image" sh -eu -c \
      'test -z "$(find /target -mindepth 1 -maxdepth 1 -print -quit)" && cp -a /source/. /target/' ||
      migration_error "не удалось скопировать данные в постоянный том"
    validate_data_volume "$data_volume" ||
      migration_error "скопированные данные не прошли итоговую проверку"
    log "данные однократно перенесены из $source_volume и проверены"
  fi
fi

if [[ ${VC_RELEASE_VERSION_SOURCE:-} == release-manager ]]; then
  app_compose config --format json | python3 "$REPO/scripts/prod/local_image_pins.py" --check-storage
fi
if [[ -n $operation_id ]]; then
  operation_record phase "$previous" >/dev/null
fi
log 'docker compose up -d --build'
if app_compose up -d --build; then
  [[ -z $operation_id ]] || operation_record composed >/dev/null
  # Caddyfile is a single-file bind mount: `git checkout` replaces the file (new inode) while the
  # container keeps the old one, and `up` does not recreate it. When the mounted copy differs from
  # the checkout, validate the new file and restart Caddy so it mounts the current one.
  if app_compose ps --status running --services 2>/dev/null | grep -qx caddy &&
     ! app_compose exec -T caddy cat /etc/caddy/Caddyfile 2>/dev/null | cmp -s - "$REPO/Caddyfile"; then
    if app_compose run --rm --no-deps -T --entrypoint caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1; then
      app_compose restart caddy >/dev/null && log 'Caddy: новый Caddyfile, контейнер перезапущен' ||
        log 'Caddy: перезапуск не удался'
    else
      log 'Caddy: новый Caddyfile не прошёл validate, действует прежняя конфигурация'
    fi
  fi
else
  code=$?
  if [[ -n $operation_id ]]; then
    # A returned nonzero command is distinct from SIGKILL/unknown completion.
    operation_record compose-failed "$code" >/dev/null
    if observed=$(observed_commit) && [[ $observed == "$previous" ]] &&
       app_compose exec -T voicechat node /app/scripts/component-readiness.mjs >/dev/null &&
       operation_record reconcile "$observed" >/dev/null; then
      log 'Compose failed; previous runtime verified, operation recovered'
    else
      operation_record finish "$code" >/dev/null
    fi
    trap - EXIT
  fi
  exit "$code"
fi

if [[ ${VC_RELEASE_VERSION_SOURCE:-} == release-manager ]]; then
  if ! app_compose config --format json | python3 "$REPO/scripts/prod/local_image_pins.py" --verify; then
    log 'health_check: owner images do not match effective release Compose'
    exit 1
  fi
fi

log 'ждём /api/health'
for ((i = 1; i <= HEALTH_TRIES; i++)); do
  if curl -fsS -m 5 "$HEALTH_URL" >/dev/null 2>&1 &&
     app_compose exec -T voicechat node /app/scripts/component-readiness.mjs; then
    if [[ -n $expected_commit && $(observed_commit) != "$expected_commit" ]]; then
      log 'Healthy runtime does not match expected commit'; sleep 5; continue
    fi
    log "=== деплой успешен: $(curl -fsS -m 5 "$HEALTH_URL") ==="
    delivery_authority verify
    # Keep the host agent's command set in sync with the healthy Core checkout.
    ops_dir=/usr/local/lib/voicechat
    install -d -m 755 "$ops_dir"
    install -m 755 "$REPO/scripts/operator/prod-ops.sh" "$ops_dir/prod-ops.sh.new"
    mv -f "$ops_dir/prod-ops.sh.new" "$ops_dir/prod-ops.sh"
    # The launcher exports VC_REPO_DIR only; load the timer settings in a subshell.
    if [[ -r /etc/voicechat/production.env ]]; then
      (
        source /etc/voicechat/production.env
        if [[ -n ${SISLEXA_COMPONENTS_DIR:-} ]]; then
          bash "$REPO/scripts/prod/component-rotation.sh" --install
        fi
      )
    fi
    cleanup_old_releases || log 'release cleanup failed after successful health check'
    exit 0
  fi
  sleep 5
done

log "!!! приложение не поднялось за $((HEALTH_TRIES * 5))с"
app_compose ps -a
app_compose logs --tail=50 voicechat || true
exit 1
