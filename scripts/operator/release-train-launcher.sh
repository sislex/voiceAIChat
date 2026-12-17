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
  IFS= read -r header < "$LOGS/$ID.log"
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
  for running in $LOGS/*.pid(N); do
    if kill -0 "$(cat $running)" 2>/dev/null; then json error job_running id "${running:t:r}"; exit 3; fi
  done
  [ -n "${GH_TOKEN:-${GITHUB_TOKEN:-}}" ] || { json error github_token_missing; exit 4; }
  ID=$(date +%Y%m%d-%H%M%S)-$RANDOM
  ( "$@" && echo JOB-OK ) > "$LOGS/$ID.log" 2>&1 &!
  PID=$!
  echo $PID > "$LOGS/$ID.pid"
  # The exit code is recorded by a watcher, because the job runs detached from this call.
  ( while kill -0 $PID 2>/dev/null; do sleep 5; done; tail -1 "$LOGS/$ID.log" | grep -q '^JOB-OK$' && echo 0 > "$LOGS/$ID.exit" || echo 1 > "$LOGS/$ID.exit" ) >/dev/null 2>&1 &!
  json id "$ID" kind "$kind"
}

train() {
  set -a; . "$CONFIG"; set +a
  export RELEASE_CENTER_TOKEN="$(cat $HOME/.sislexa/config/core/api.token)"
  cd "${CORE_CHECKOUT:-$HOME/.sislexa/worktrees/core-pub}" || return 5
  git fetch -q origin && git checkout -q --detach origin/dev || return 6
  node scripts/release-train.mjs run --apps "$1" --from-dev --no-tests | tee /dev/stderr | grep -q 'Release train .*: completed'
}

# Core UI: the machine's release script promotes dev, bumps the patch, publishes, pins it in Core dev;
# then the vendor archives are uploaded so Core installs resolve the new pin.
core_ui() {
  local summary=$1 old new
  old=$(gh api 'repos/sislex/sislexa-core-ui/contents/package.json?ref=main' --jq .content | base64 -d | python3 -c 'import json,sys; print(json.load(sys.stdin)["version"])') || return 7
  new=$(python3 -c 'import sys; a=sys.argv[1].split("."); a[-1]=str(int(a[-1])+1); print(".".join(a))' "$old")
  echo "Core UI $old -> $new"
  "$HOME/.local/bin/sislexa-core-ui-release-dev" "$old" "$new" "$summary" || return 8
  cd "${CORE_CHECKOUT:-$HOME/.sislexa/worktrees/core-pub}" && git fetch -q origin && git reset -q --hard origin/dev \
    && npm run -s vendor:fetch && GITHUB_TOKEN=${GH_TOKEN:-$GITHUB_TOKEN} npm run -s vendor:publish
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
  core-ui)
    [[ ${#2} -ge 4 && ${#2} -le 2000 && ${2:-} =~ '^[A-Za-z0-9+/=]+$' ]] || { json error invalid_summary; exit 2; }
    SUMMARY=$(printf %s "$2" | base64 -d 2>/dev/null) && [ -n "$SUMMARY" ] || { json error invalid_summary; exit 2; }
    [ -x "$HOME/.local/bin/sislexa-core-ui-release-dev" ] || { json error core_ui_release_script_missing; exit 4; }
    launch core-ui core_ui "$SUMMARY" ;;
  image)
    [[ ${2:-} == storage && ${3:-} =~ '^[0-9a-f]{40}$' ]] || { json error invalid_image; exit 2; }
    launch image image "$2" "$3" ;;
  status)
    ID=${2:-}
    [[ $ID =~ '^[0-9]{8}-[0-9]{6}-[0-9]{1,5}$' ]] || { json error invalid_id; exit 2; }
    [ -f "$LOGS/$ID.log" ] || { json error not_found; exit 2; }
    RUNNING=false; [ -f "$LOGS/$ID.pid" ] && kill -0 "$(cat $LOGS/$ID.pid)" 2>/dev/null && RUNNING=true
    EXIT=$(cat "$LOGS/$ID.exit" 2>/dev/null || echo)
    json id "$ID" running "$RUNNING" exit "$EXIT" tail "$(status_tail | redact)" ;;
  *) json error usage; exit 2 ;;
esac
