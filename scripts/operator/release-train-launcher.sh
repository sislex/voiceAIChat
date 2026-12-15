#!/bin/zsh
# Release train launcher for the operator mode. Installed on a build machine as
# ~/.sislexa/bin/sislexa-release-train-launcher; Core runs it through the machine agent with validated
# arguments only. Secrets stay on the machine: the Release Center token is read from
# ~/.sislexa/config/core/api.token, the GitHub token from GH_TOKEN (zsh loads ~/.zshenv), the
# rest from ~/.sislexa/config/release-train.env (RELEASE_CENTER_URL, RELEASE_CENTER_PROJECT_ID,
# RELEASE_CENTER_AGENT_ID, optional NODE_EXTRA_CA_CERTS and CORE_CHECKOUT).
#
#   sislexa-release-train-launcher start core,make   # train from origin/dev, never deploys
#   sislexa-release-train-launcher status <id>        # JSON: running, exit code, last log lines
set -u
LOGS=$HOME/.sislexa/logs/release-train
CONFIG=$HOME/.sislexa/config/release-train.env
mkdir -p "$LOGS"
json() { python3 -c 'import json,sys; print(json.dumps(dict(zip(sys.argv[1::2], sys.argv[2::2]))))' "$@"; }
redact() { sed -E 's/(gh[pousr]_|github_pat_)[A-Za-z0-9_]{16,}/<hidden>/g; s/(Bearer|token)[ =:]+[A-Za-z0-9._~+\/-]{16,}/\1 <hidden>/Ig'; }

case "${1:-}" in
  start)
    APPS=${2:-}
    [[ $APPS =~ '^[a-z][a-z0-9-]{1,30}(,[a-z][a-z0-9-]{1,30}){0,11}$' ]] || { json error invalid_apps; exit 2; }
    for running in $LOGS/*.pid(N); do
      if kill -0 "$(cat $running)" 2>/dev/null; then json error train_running id "${running:t:r}"; exit 3; fi
    done
    [ -f "$CONFIG" ] || { json error config_missing; exit 4; }
    [ -s "$HOME/.sislexa/config/core/api.token" ] || { json error release_center_token_missing; exit 4; }
    [ -n "${GH_TOKEN:-${GITHUB_TOKEN:-}}" ] || { json error github_token_missing; exit 4; }
    ID=$(date +%Y%m%d-%H%M%S)-$RANDOM
    (
      set -a; . "$CONFIG"; set +a
      export RELEASE_CENTER_TOKEN="$(cat $HOME/.sislexa/config/core/api.token)"
      cd "${CORE_CHECKOUT:-$HOME/.sislexa/worktrees/core-pub}" || exit 5
      git fetch -q origin && git checkout -q --detach origin/dev || exit 6
      node scripts/release-train.mjs run --apps "$APPS" --from-dev --no-tests
    ) > "$LOGS/$ID.log" 2>&1 &!
    PID=$!
    echo $PID > "$LOGS/$ID.pid"
    # The exit code is recorded by a watcher, because the train runs detached from this call.
    ( while kill -0 $PID 2>/dev/null; do sleep 5; done; grep -q 'Release train .*: completed' "$LOGS/$ID.log" && echo 0 > "$LOGS/$ID.exit" || echo 1 > "$LOGS/$ID.exit" ) >/dev/null 2>&1 &!
    json id "$ID" apps "$APPS" ;;
  status)
    ID=${2:-}
    [[ $ID =~ '^[0-9]{8}-[0-9]{6}-[0-9]{1,5}$' ]] || { json error invalid_id; exit 2; }
    [ -f "$LOGS/$ID.log" ] || { json error not_found; exit 2; }
    RUNNING=false; [ -f "$LOGS/$ID.pid" ] && kill -0 "$(cat $LOGS/$ID.pid)" 2>/dev/null && RUNNING=true
    EXIT=$(cat "$LOGS/$ID.exit" 2>/dev/null || echo)
    json id "$ID" running "$RUNNING" exit "$EXIT" tail "$(tail -40 "$LOGS/$ID.log" | redact)" ;;
  *) json error usage; exit 2 ;;
esac
