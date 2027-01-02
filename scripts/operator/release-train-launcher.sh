#!/bin/zsh
# Release train launcher for the operator mode. Installed on a build machine as
# ~/.sislexa/bin/sislexa-release-train-launcher; Core runs it through the machine agent with validated
# arguments only. Secrets stay on the machine: the Release Center token is read from
# ~/.sislexa/config/core/api.token, the GitHub token from GH_TOKEN (zsh loads ~/.zshenv), the
# rest from ~/.sislexa/config/release-train.env (RELEASE_CENTER_URL, RELEASE_CENTER_PROJECT_ID,
# RELEASE_CENTER_AGENT_ID, optional NODE_EXTRA_CA_CERTS and CORE_CHECKOUT).
#
#   sislexa-release-train-launcher start core,make     # train from origin/dev, never deploys
#   sislexa-release-train-launcher core-ui <base64 summary>  # release Core UI (next patch) and pin it in Core dev
#   sislexa-release-train-launcher image storage <sha>  # build linux/amd64 image of a commit and push it to GHCR
#   sislexa-release-train-launcher resume <failed job id> <project id>
#   sislexa-release-train-launcher status <id>          # JSON: running, exit code, last log lines
# Only one job runs at a time.
set -u
LOGS=$HOME/.sislexa/logs/release-train
CONFIG=$HOME/.sislexa/config/release-train.env
mkdir -p "$LOGS"
json() { python3 -c 'import json,sys; print(json.dumps(dict(zip(sys.argv[1::2], sys.argv[2::2]))))' "$@"; }
redact() { sed -E 's/(gh[pousr]_|github_pat_|npm_)[A-Za-z0-9_]{16,}/<hidden>/g; s/(Bearer|token)[ =:]+[A-Za-z0-9._~+\/-]{16,}/\1 <hidden>/Ig'; }

# The Core UI publisher reports retry logs separately, then may try to print
# a nonexistent unsuffixed log. Keep the job error even if the retry log is gone.
status_tail() {
  local lines=$(tail -40 "$LOGS/$ID.log")
  print -r -- "$lines"
  [[ $RUNNING == false && $EXIT == 1 ]] || return 0
  local header
  header=$(grep -m1 '^Core UI .* -> ' "$LOGS/$ID.log")
  [[ $header == "Core UI "*" -> "* ]] || return 0
  local retry='(^|[^[:alnum:]_./-])((/[^[:space:]"]*/)?publish-v[0-9]+\.[0-9]+\.[0-9]+-try2\.log)($|[^[:alnum:]_.-])'
  [[ $lines =~ $retry ]] || return 0
  local file=$match[2]
  [[ $file == /* ]] || file="$LOGS/$file"
  [[ -f $file && -r $file && ! -L $file ]] || return 0
  tail -20 "$file" 2>/dev/null || true
}

# Runs one detached job; its last line "JOB-OK" marks success. Prints the job id as JSON.
launch() {
  local kind=$1; shift
  mkdir "$LOGS/.launch" 2>/dev/null || { json error launcher_busy; exit 3; }
  trap 'rmdir "$LOGS/.launch"' EXIT
  for running in $LOGS/*.pid(N); do
    # A finished job has its exit code recorded; its process id may since belong to another program.
    [[ -f ${running:r}.exit ]] && continue
    if kill -0 "$(cat $running)" 2>/dev/null; then json error job_running id "${running:t:r}"; exit 3; fi
  done
  # A build machine without the token in its shell profile keeps it in the configuration folder.
  if [[ -z ${GH_TOKEN:-${GITHUB_TOKEN:-}} && -s $HOME/.sislexa/config/github.token ]]; then
    export GH_TOKEN="$(<$HOME/.sislexa/config/github.token)"
  fi
  [ -n "${GH_TOKEN:-${GITHUB_TOKEN:-}}" ] || { json error github_token_missing; exit 4; }
  if [[ $kind == resume && -f "$LOGS/$SOURCE.next" ]]; then
    json error already_resumed id "$(<"$LOGS/$SOURCE.next")"
    exit 3
  fi
  ID=$(date +%Y%m%d-%H%M%S)-$RANDOM
  while [[ -e "$LOGS/$ID.log" ]]; do ID=$(date +%Y%m%d-%H%M%S)-$RANDOM; done
  if [[ $kind == resume ]]; then
    print -r -- "$JOURNAL" > "$LOGS/$ID.resume" || exit 4
    print -r -- "$ID" > "$LOGS/$SOURCE.next" || exit 4
  fi
  if [[ $kind == core-ui && -n ${REQUEST:-} ]]; then
    # Reserve the exact request under the launch lock before detaching.
    ( set -C; print -r -- "$ID" > "$LOGS/$REQUEST.package" ) || { json error launcher_busy; exit 3; }
  fi
  ( "$@" && echo JOB-OK ) > "$LOGS/$ID.log" 2>&1 &!
  PID=$!
  echo $PID > "$LOGS/$ID.pid"
  # The exit code is recorded by a watcher, because the job runs detached from this call.
  ( while kill -0 $PID 2>/dev/null; do sleep 5; done; tail -1 "$LOGS/$ID.log" | grep -q '^JOB-OK$' && echo 0 > "$LOGS/$ID.exit" || echo 1 > "$LOGS/$ID.exit" ) >/dev/null 2>&1 &!
  json id "$ID" kind "$kind"
}

train() {
  set -a; . "$CONFIG" || return 5; set +a
  export RELEASE_CENTER_TOKEN="$(cat $HOME/.sislexa/config/core/api.token)"
  cd "${CORE_CHECKOUT:-$HOME/.sislexa/worktrees/core-pub}" || return 5
  git fetch -q origin && git checkout -q --detach origin/dev || return 6
  setopt localoptions pipefail
  node scripts/release-train.mjs run --apps "$1" --from-dev --no-tests | awk '
    { print; fflush() }
    /^Release train .*: completed$/ { completed = 1 }
    END { exit !completed }
  '
}

# Resolve the CLI UUID only from the failed job on this machine. A retry of
# a failed resume uses the sidecar, never a caller-provided journal path.
resume_train() {
  local journal=$1 project=$2
  set -a; . "$CONFIG" || return 5; set +a
  [[ ${RELEASE_CENTER_PROJECT_ID:-} == "$project" ]] || { echo project_mismatch; return 5; }
  export RELEASE_CENTER_TOKEN="$(cat $HOME/.sislexa/config/core/api.token)"
  cd "${CORE_CHECKOUT:-$HOME/.sislexa/worktrees/core-pub}" || return 5
  git fetch -q origin && git checkout -q --detach origin/dev || return 6
  # Require the guarded entry point. Older checkouts must fail closed.
  node --input-type=module -e '
    import { runOperatorResume } from "./scripts/release-train-run.mjs"
    await runOperatorResume(process.argv.slice(2), process.argv[1])
  ' -- "$project" run --resume "$journal"
}

# The installed publisher runs outside this repository. Intercept Git only in
# its process tree so a failed fetch can return to the original pin step.
publisher_git() {
  local git=$CORE_UI_REAL_GIT
  local -a prefix
  while [[ ${1:-} == -C && $# -ge 2 ]]; do
    prefix+=("$1" "$2")
    shift 2
  done
  if [[ ${1:-} != fetch ]]; then
    exec "$git" "${prefix[@]}" "$@"
  fi

  local errors rc line sha='' target='' other=0
  local race="^error: cannot lock ref 'refs/remotes/origin/dev': is at ([0-9a-f]{40}) but expected [0-9a-f]{40}$"
  # Preserve stdout and replay Git's diagnostic even on successful recovery.
  { errors=$(LC_ALL=C "$git" "${prefix[@]}" "$@" 2>&1 >&3); } 3>&1
  rc=$?
  [[ -z $errors ]] || print -ru2 -- "$errors"
  (( rc )) || return 0
  for line in "${(@f)errors}"; do
    if [[ -z $sha && $line =~ $race ]]; then
      sha=$match[1]
    elif [[ $line == *' ! '* ]]; then
      # Compare the advertised target too when Git prints its range.
      local update="^[[:space:]]*![[:space:]]+[0-9a-f]+\.\.([0-9a-f]+)[[:space:]]+dev[[:space:]]+->[[:space:]]+origin/dev[[:space:]]+\(unable to update local ref\)$"
      if [[ $line =~ $update ]]; then target=$match[1]; else other=1; fi
    elif [[ $line == error:* || $line == fatal:* ]]; then
      other=1
    fi
  done
  [[ -n $sha && $sha == "$target"* && $other == 0 ]] || return $rc

  # Fetch only into FETCH_HEAD. Never force or delete the tracking ref.
  local ref=refs/remotes/origin/dev remote
  print -ru2 -- "Core UI: verifying concurrent origin/dev update at $sha"
  [[ $("$git" "${prefix[@]}" rev-parse --verify "$ref") == "$sha" ]] || return $rc
  "$git" "${prefix[@]}" fetch --no-tags --refmap= origin refs/heads/dev || return $rc
  remote=$("$git" "${prefix[@]}" ls-remote --exit-code origin refs/heads/dev) || return $rc
  if [[ $remote != "$sha	refs/heads/dev" ||
        $("$git" "${prefix[@]}" rev-parse --verify FETCH_HEAD) != "$sha" ||
        $("$git" "${prefix[@]}" rev-parse --verify "$ref") != "$sha" ]]; then
    print -ru2 -- "Core UI: dev SHA mismatch, expected $sha, remote $remote"
    return $rc
  fi
  print -ru2 -- "Core UI: confirmed origin/dev at $sha, continuing"
}

run_core_ui_publisher() {
  local bin
  bin=$(mktemp -d) || return 1
  {
    { print -r -- '#!/bin/zsh -f'; functions publisher_git; print -r -- 'publisher_git "$@"'; } > "$bin/git" || return 1
    chmod 700 "$bin/git" || return 1
    CORE_UI_REAL_GIT="${commands[git]}" PATH="$bin:$PATH" \
      "$HOME/.local/bin/sislexa-core-ui-release-dev" "$@"
  } always {
    rm -f "$bin/git"
    rmdir "$bin"
  }
}

# Core UI: the machine's release script promotes dev, bumps the patch, publishes, pins it in Core dev;
# then the vendor archives are uploaded so Core installs resolve the new pin.
core_ui() {
  local summary=$1 old new
  old=$(gh api 'repos/sislex/sislexa-core-ui/contents/package.json?ref=main' --jq .content | base64 -d | python3 -c 'import json,sys; print(json.load(sys.stdin)["version"])') || return 7
  [[ -z ${2:-} || $2 == "$old" ]] || { echo "Core UI main moved"; return 7; }
  new=$(python3 -c 'import sys; a=sys.argv[1].split("."); a[-1]=str(int(a[-1])+1); print(".".join(a))' "$old")
  echo "Core UI $old -> $new"
  run_core_ui_publisher "$old" "$new" "$summary" || return 8
  cd "${CORE_CHECKOUT:-$HOME/.sislexa/worktrees/core-pub}" || return 8
  local changes
  changes=$(git status --porcelain) && [[ -z $changes ]] || { echo "Core checkout dirty or unavailable"; return 8; }
  CORE_UI_REAL_GIT="${commands[git]}" publisher_git fetch -q origin \
    && git checkout -q --detach --no-overwrite-ignore origin/dev \
    && npm run -s vendor:fetch && GITHUB_TOKEN=${GH_TOKEN:-$GITHUB_TOKEN} npm run -s vendor:publish
}

# A separate verb fails closed on machines with an old launcher. Keep the
# publisher in its own shell so the Git retry wrapper stays local to that job.
ship_ui() {
  set -a; . "$CONFIG" || return 5; set +a
  export RELEASE_CENTER_TOKEN="$(<"$HOME/.sislexa/config/core/api.token")"
  export CORE_CHECKOUT=${CORE_CHECKOUT:-$HOME/.sislexa/worktrees/core-pub}
  cd "$CORE_CHECKOUT" || return 5
  local changes
  changes=$(git status --porcelain) && [[ -z $changes ]] || { echo "Core checkout dirty or unavailable"; return 8; }
  CORE_UI_REAL_GIT="${commands[git]}" publisher_git fetch -q origin \
    && git checkout -q --detach --no-overwrite-ignore origin/dev || return 6
  node --input-type=module -e '
    import { execFileSync } from "node:child_process"
    import { runOperatorUi } from "./scripts/release-train-run.mjs"
    const [, apps, summary, functions] = process.argv
    await runOperatorUi(apps, version => {
      execFileSync("zsh", ["-fc", functions + "\ncore_ui \"$1\" \"$2\"", "publisher", summary, version], { stdio: "inherit" })
    })
  ' -- "$1" "$2" "$(functions publisher_git run_core_ui_publisher core_ui)"
}

# Images of owner repositories that production runs outside the release train.
image() {
  local name=$1 sha=$2 dockerfile work
  case $name in
    storage) dockerfile=apps/service/Dockerfile ;;
    *) echo "unknown image $name"; return 9 ;;
  esac
  work=$(mktemp -d) || return 10
  gh api "repos/sislex/$name/tarball/$sha" > "$work/source.tgz" && mkdir "$work/src" && tar xzf "$work/source.tgz" --strip-components 1 -C "$work/src" || return 11
  if [[ -f "$CONFIG" ]]; then . "$CONFIG"; fi
  local core=${CORE_CHECKOUT:-$HOME/.sislexa/worktrees/core-pub}
  node "$core/scripts/release-train-docker.mjs" "$sha" "$work/src/$dockerfile" "$work/src" || return 12
  rm -rf "$work"
  echo "pushed ghcr.io/sislex/$name:$sha-amd64"
}

case "${1:-}" in
  start)
    APPS=${2:-}
    [[ $APPS =~ '^[a-z][a-z0-9-]{1,30}(,[a-z][a-z0-9-]{1,30}){0,11}$' ]] || { json error invalid_apps; exit 2; }
    [ -f "$CONFIG" ] || { json error config_missing; exit 4; }
    [ -s "$HOME/.sislexa/config/core/api.token" ] || { json error release_center_token_missing; exit 4; }
    launch train train "$APPS" ;;
  resume)
    SOURCE=${2:-}
    [[ $SOURCE =~ '^[0-9]{8}-[0-9]{6}-[0-9]{1,5}$' && ${3:-} =~ '^[a-zA-Z0-9_-]{1,128}$' ]] || { json error invalid_id; exit 2; }
    [[ -f "$LOGS/$SOURCE.log" && -f "$LOGS/$SOURCE.exit" && $(<"$LOGS/$SOURCE.exit") == 1 ]] || { json error not_failed; exit 3; }
    if [[ -f "$LOGS/$SOURCE.resume" ]]; then
      JOURNAL=$(<"$LOGS/$SOURCE.resume")
    else
      JOURNAL=$(python3 -c '
import re,sys
with open(sys.argv[1], errors="replace") as log:
    ids = {m[1] for line in log if (m := re.fullmatch(r"Release train ([a-f0-9-]+) stopped at branch; run --resume \1", line.strip()))}
if len(ids) == 1: print(ids.pop())
' "$LOGS/$SOURCE.log" 2>/dev/null)
    fi
    [[ $JOURNAL =~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' ]] || { json error journal_not_found; exit 3; }
    [ -f "$CONFIG" ] || { json error config_missing; exit 4; }
    [ -s "$HOME/.sislexa/config/core/api.token" ] || { json error release_center_token_missing; exit 4; }
    launch resume resume_train "$JOURNAL" "$3" ;;
  core-ui|ship-ui)
    REQUEST=${3:-}
    if [[ $1 == ship-ui ]]; then REQUEST=${4:-}; fi
    [[ -z $REQUEST || $REQUEST =~ '^[0-9a-f]{32}$' ]] || { json error usage; exit 2; }
    [[ ${#2} -ge 4 && ${#2} -le 2000 && ${2:-} =~ '^[A-Za-z0-9+/=]+$' ]] || { json error invalid_summary; exit 2; }
    SUMMARY=$(printf %s "$2" | base64 -d 2>/dev/null) && [ -n "$SUMMARY" ] || { json error invalid_summary; exit 2; }
    [ -x "$HOME/.local/bin/sislexa-core-ui-release-dev" ] || { json error core_ui_release_script_missing; exit 4; }
    if [[ $1 == ship-ui ]]; then
      [[ ${3:-} =~ '^[a-z][a-z0-9-]{1,30}(,[a-z][a-z0-9-]{1,30}){0,11}$' ]] || { json error invalid_apps; exit 2; }
      [ -f "$CONFIG" ] || { json error config_missing; exit 4; }
      [ -s "$HOME/.sislexa/config/core/api.token" ] || { json error release_center_token_missing; exit 4; }
      launch core-ui ship_ui "$3" "$SUMMARY"
    else
      launch core-ui core_ui "$SUMMARY"
    fi ;;
  image)
    [[ ${2:-} == storage && ${3:-} =~ '^[0-9a-f]{40}$' ]] || { json error invalid_image; exit 2; }
    launch image image "$2" "$3" ;;
  package-status|status)
    ID=${2:-}
    if [[ $1 == package-status ]]; then
      REQUEST=$ID
      [[ $REQUEST =~ '^[0-9a-f]{32}$' ]] || { json error invalid_id; exit 2; }
      [[ -f "$LOGS/$REQUEST.package" ]] || { json error not_found; exit 2; }
      ID=$(<"$LOGS/$REQUEST.package")
    fi
    [[ $ID =~ '^[0-9]{8}-[0-9]{6}-[0-9]{1,5}$' ]] || { json error invalid_id; exit 2; }
    [ -f "$LOGS/$ID.log" ] || { json error not_found; exit 2; }
    RUNNING=false; [ ! -f "$LOGS/$ID.exit" ] && [ -f "$LOGS/$ID.pid" ] && kill -0 "$(cat $LOGS/$ID.pid)" 2>/dev/null && RUNNING=true
    EXIT=$(cat "$LOGS/$ID.exit" 2>/dev/null || echo)
    if [[ $1 == package-status ]]; then
      [[ -f "$LOGS/$ID.pid" && ( -z $EXIT || $EXIT == 0 || $EXIT == 1 ) ]] || { json error not_found; exit 2; }
      json id "$ID" kind core-ui recoveryId "$REQUEST" running "$RUNNING" exit "$EXIT"
      exit 0
    fi
    if [[ -f "$LOGS/$ID.resume" ]]; then
      REASON=""
      if [[ $EXIT == 1 ]]; then
        REASON=$(tail -1 "$LOGS/$ID.log")
        case $REASON in
          project_mismatch|not_resumable|incomplete_checkpoints|journal_changed|journal_locked|journal_unavailable|dev_moved|branch_conflict|target_changed) ;;
          *) REASON=resume_failed ;;
        esac
      fi
      json id "$ID" kind resume running "$RUNNING" exit "$EXIT" reason "$REASON"
    else
      EVENTS=$(grep -E '^RELEASE (docker (starting|started|failed|retained|stopped)|cli (updated|unchanged|ci-pending|ci-failed|ci-unavailable) [a-f0-9]{40}|reuse [a-z0-9,-]+ [0-9]+\.[0-9]+\.[0-9]+)$' "$LOGS/$ID.log" | cut -c1-256 | tail -32)
      json id "$ID" running "$RUNNING" exit "$EXIT" events "$EVENTS" tail "$(status_tail | redact)"
    fi ;;
  *) json error usage; exit 2 ;;
esac
