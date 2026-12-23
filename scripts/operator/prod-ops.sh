#!/bin/bash
# Production operations for the operator mode. Installed on the production host as
# /usr/local/lib/voicechat/prod-ops.sh; Core runs it through the host's machine agent with
# validated arguments only. Every answer is one JSON line; logs and query output are redacted.
#
#   prod-ops.sh disk                       # root filesystem usage and Docker image size
#   prod-ops.sh containers                 # name, image, status of the compose project
#   prod-ops.sh logs <service> <lines>     # last lines (≤ 300) of one service, without secrets
#   prod-ops.sh query <name>               # one of the fixed read-only queries below
#   prod-ops.sh select <base64 sql>        # one read-only SELECT or WITH statement, 200 rows at most
#   prod-ops.sh switch <service> <image>   # pin a service image in the running Compose chain and recreate it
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
  select)
    # The statement arrives base64-encoded so that no shell quoting is involved. The transaction is
    # read-only on the server side; the checks below only reject what is obviously not a single query.
    sql=$(printf '%s' "${2:-}" | base64 -d 2>/dev/null | tr '\n' ' ') || sql=''
    sql=${sql%"${sql##*[![:space:];]}"}
    shopt -s nocasematch
    [[ -n $sql && ${#sql} -le 4000 && $sql =~ ^[[:space:]]*(select|with)[[:space:]] && $sql != *';'* && $sql != *'\'* ]] \
      || { json error invalid_select hint "one SELECT or WITH statement, no semicolons, 4000 characters at most"; exit 2; }
    shopt -u nocasematch
    out=$(docker exec -i -e PGOPTIONS='-c default_transaction_read_only=on -c statement_timeout=15000' "$(container postgres)" \
      sh -c 'psql -X -U "$POSTGRES_USER" -d "$POSTGRES_DB" -A -F " | " -P footer=off -v ON_ERROR_STOP=1' <<<"select * from ($sql) as operator_select limit 200" 2>&1 | redact | cut -c1-2000 | head -201)
    json rows "$out" ;;
  switch)
    service=${2:-}; image=${3:-}
    [[ $service =~ $SERVICE && $image =~ $IMAGE ]] || { json error invalid_arguments; exit 2; }
    python3 - "$PROJECT" "$service" "$image" "$OVERRIDES" "$ENV_FILE" "$BACKUPS" <<'PY'
import fcntl, json, os, re, subprocess, sys, tempfile, time
from pathlib import Path

project, service, image = sys.argv[1:4]
root, env, backups = map(Path, sys.argv[4:])
container = f"{project}-{service}-1"


def fail(error, **details):
    print(json.dumps(dict(error=error, **details)))
    sys.exit(3)


def run(*args, cwd=None):
    return subprocess.run(args, cwd=cwd, stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)


def inspect():
    result = run("docker", "inspect", container, "--format",
                 "{{json .Config.Labels}}\n{{.Config.Image}}\n{{.State.Status}}")
    if result.returncode:
        return None
    labels, reference, status = result.stdout.splitlines()
    return json.loads(labels), reference, status


def compose(*command, candidate=None):
    args = ["docker", "compose", "-p", project]
    for path in files:
        args.extend(["-f", candidate if candidate and path == source else path])
    settings = candidate if candidate and source == env else env
    return run("bash", "-ec", 'set -a; . "$1" >/dev/null; shift; exec "$@"',
               "compose", settings, *args, *command, cwd=wd)


def config(candidate=None):
    result = compose("config", "--format", "json", candidate=candidate)
    if result.returncode:
        fail("compose_config_failed")
    return json.loads(result.stdout)["services"]


def release_edit(text):
    # Accept only the format emitted by local_image_pins.render_local_image_pins.
    lines = text.splitlines(keepends=True)
    if not lines or lines[0] != "services:\n" or (len(lines) - 1) % 4:
        fail("invalid_release_override")
    pins = {}
    for i in range(1, len(lines), 4):
        key = re.fullmatch(r"  ([\w.-]+):\n", lines[i])
        if (not key or key[1] in pins or lines[i+1] != "    build: !reset null\n"
                or not lines[i+2].startswith("    image: ")
                or lines[i+3].rstrip() != "    pull_policy: never"):
            fail("invalid_release_override")
        pins[key[1]] = i + 2
    if service not in pins:
        return None
    index = pins[service]
    if json.loads(lines[index].split(":", 1)[1]) != previous:
        fail("image_mismatch")
    lines[index] = f"    image: {json.dumps(image)}\n"
    return "".join(lines)


def storage_edit(text):
    # storage-provision.sh makes the image assignment optional in its managed block.
    if sum(p.parts[-2:] == ("deploy", "compose.storage.yml") for p in files) != 1:
        fail("service_not_in_override")
    assignment = f"export VC_STORAGE_IMAGE={image}"
    matches = list(re.finditer(r"(?m)^[ \t]*(?:export[ \t]+)?VC_STORAGE_IMAGE[ \t]*=.*$", text))
    if len(matches) == 1:
        match = matches[0]
        if re.fullmatch(r"""(?:export )?VC_STORAGE_IMAGE=(?:[\w./:@-]+|"[\w./:@-]+"|'[\w./:@-]+')""", match[0]):
            return text[:match.start()] + assignment + text[match.end():]
    start = "# >>> storage (managed by scripts/prod/storage-provision.sh)"
    end = "# <<< storage"
    lines = text.splitlines(keepends=True)
    if not matches and lines.count(start + "\n") == lines.count(end + "\n") == 1:
        index = lines.index(end + "\n")
        if lines.index(start + "\n") < index:
            lines.insert(index, assignment + "\n")
            return "".join(lines)
    fail("ambiguous_storage_image")


def recreate(reference):
    result = compose("up", "-d", "--no-deps", "--no-build", "--pull", "never", service)
    if result.returncode:
        return False
    time.sleep(5)
    current = inspect()
    return current and current[1:] == (reference, "running")


try:
    # Serialize switches even across atomic replacement of the selected file.
    lock = os.open(env.parent, os.O_RDONLY)
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    active = inspect()
    if not active or active[2] != "running":
        fail("service_not_running")
    labels, previous, _ = active
    wd = Path(labels["com.docker.compose.project.working_dir"])
    files = list(map(Path, labels["com.docker.compose.project.config_files"].split(",")))
    if (labels["com.docker.compose.project"] != project or labels["com.docker.compose.service"] != service
            or not wd.is_absolute() or any(not p.is_absolute() or not p.is_file() for p in files)):
        fail("invalid_compose_chain")
    releases = [p for p in files if p.parent == root]
    if len(releases) > 1 or any(not p.match("release-*.yml") or p.is_symlink() for p in releases):
        fail("ambiguous_release_override")
    source = releases[0] if releases else env
    if env.is_symlink():
        fail("invalid_compose_chain")
    original = source.read_bytes()
    updated = release_edit(original.decode()) if releases else None
    if updated is None:
        if service != "storage":
            fail("service_not_in_override" if releases else "no_release_override")
        if source != env:
            source = env
            original = env.read_bytes()
        updated = storage_edit(original.decode())

    expected = config()
    if expected[service]["image"] != previous:
        fail("image_mismatch")
    expected[service]["image"] = image
    with tempfile.TemporaryDirectory(dir=source.parent) as tmp:
        candidate = Path(tmp) / source.name
        restore = Path(tmp) / "original"
        stat = source.stat()
        for path, data in [(candidate, updated.encode()), (restore, original)]:
            path.write_bytes(data)
            os.chown(path, stat.st_uid, stat.st_gid)
            path.chmod(stat.st_mode)
        if config(candidate) != expected:
            fail("ambiguous_image_source")
        if run("docker", "pull", "-q", image).returncode and run("docker", "image", "inspect", image).returncode:
            fail("image_unavailable")
        if source.read_bytes() != original or inspect() != active or config(candidate) != expected:
            fail("compose_config_changed")
        backups.mkdir(mode=0o700, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=backups, prefix=source.name + ".bak-", delete=False) as backup:
            backup.write(original)
        details = dict(service=service, previous=previous, backup=backup.name, source=str(source))
        candidate.replace(source)
        try:
            if not recreate(image):
                raise RuntimeError()
        except Exception:
            details["rollback"] = "failed"
            try:
                restore.replace(source)
                if recreate(previous):
                    details["rollback"] = "restored"
            finally:
                fail("switch_failed", **details)
        print(json.dumps(dict(image=image, status="running", **details)))
except (OSError, ValueError, KeyError, TypeError):
    fail("invalid_switch_configuration")
PY
    ;;
  tokens)
    days=${2:-14}
    [[ $days =~ ^[0-9]{1,2}$ ]] || { json error invalid_arguments; exit 2; }
    out=$(bash /usr/local/lib/voicechat/component-rotation.sh --dry-run --days "$days" 2>&1 | grep -E '^(would_renew|FAIL|skip)' | redact | head -40)
    last=$(systemctl show voicechat-component-rotation.service -p Result -p ExecMainExitTimestamp --no-pager 2>/dev/null | tr '\n' ' ')
    next=$(systemctl show voicechat-component-rotation.timer -p NextElapseUSecRealtime --no-pager 2>/dev/null)
    json days "$days" expiring "${out:-none}" lastRun "$last" nextRun "$next" ;;
  *) json error usage; exit 2 ;;
esac
