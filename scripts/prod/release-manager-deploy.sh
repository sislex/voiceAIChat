#!/usr/bin/env bash
# Release-manager entrypoint: bind the selected checkout to its installed Compose
# chain and keep independently owned services on their running local images.
set -Eeuo pipefail

# Until the launcher takes over, only checkout validation, image pulls and
# builds can have run. After handoff only the operation record is authoritative.
before_launch=1
finish_wrapper() {
  local status=$?
  [[ -z ${config:-} ]] || rm -f -- "$config"
  [[ -z ${switches:-} ]] || rm -f -- "$switches"
  if (( before_launch && status != 0 )); then
    printf '\nVC_DEPLOY_FAILED_BEFORE_SWITCH\n'
    exit 78
  fi
  exit "$status"
}
config=
switches=
trap finish_wrapper EXIT

: "${VC_RELEASE_VERSION:?Release version is required}"
: "${VC_RELEASE_EXPECTED_COMMIT:?Selected release SHA is required}"
[[ $VC_RELEASE_EXPECTED_COMMIT =~ ^[a-f0-9]{40}$ ]]
checkout=$(pwd -P)
[[ "$(git rev-parse HEAD)" == "$VC_RELEASE_EXPECTED_COMMIT" ]]
[[ -z "$(git status --porcelain --untracked-files=no)" ]]
[[ "$(git branch --show-current)" == "release/$VC_RELEASE_VERSION" ]]

[[ -r /etc/voicechat/production.env ]]
# Preserve the selected target while reading the installed release identity.
selected_commit=$VC_RELEASE_EXPECTED_COMMIT
selected_version=$VC_RELEASE_VERSION
unset VC_RELEASE_EXPECTED_COMMIT
set -a
source /etc/voicechat/production.env
set +a
export VC_RELEASE_PREVIOUS_COMMIT=${VC_RELEASE_PREVIOUS_COMMIT:-${VC_RELEASE_EXPECTED_COMMIT:-}}
export VC_RELEASE_EXPECTED_COMMIT=$selected_commit
export VC_RELEASE_VERSION=$selected_version
: "${VC_REPO_DIR:?Installed production checkout is required}"
: "${COMPOSE_FILE:?Installed Compose chain is required}"
old=$VC_REPO_DIR
export VC_RELEASE_PREVIOUS_REPO=$old
if [[ $old != "$checkout" ]]; then
  [[ $COMPOSE_FILE == *"$old"* ]]
  export COMPOSE_FILE=${COMPOSE_FILE//"$old"/"$checkout"}
fi
export VC_REPO_DIR=$checkout
# Environment switches (environment-apply.sh) stay in the chain: a Core release must not revert
# a service the environment configuration moved; the running-image pins below keep it anyway.
environment_current=${VC_ENVIRONMENT_OVERRIDES:-/etc/voicechat/environment-overrides}/current.yml
if [[ -L $environment_current && -r $environment_current ]]; then
  case ":$COMPOSE_FILE:" in *":$environment_current:"*) ;; *) export COMPOSE_FILE="$COMPOSE_FILE:$environment_current" ;; esac
fi
export VC_RELEASE_VERSION_SOURCE=release-manager

# Pin exactly the services that the detached launcher will activate. Inactive
# profiles are omitted by Compose config and would otherwise escape image pins.
settings=$(python3 scripts/prod/compose_env.py applications)
while IFS= read -r line; do [[ -n $line ]] && export "$line"; done <<<"$settings"

root=/etc/voicechat/release-overrides
install -d -m 0700 "$root"
operation="release-${VC_RELEASE_VERSION}-${VC_RELEASE_EXPECTED_COMMIT:0:12}-$(date +%s%N)"
override="$root/$operation.yml"
config=$(mktemp "$root/.compose-XXXXXXXX.json")
python3 scripts/prod/compose_env.py run --deployment -- config --format json > "$config"
# A composed release moves owner images on purpose: pull exactly those before pinning, so `up`
# itself still neither builds nor pulls, and a missing image stops the deploy before any switch.
switches=$(mktemp "$root/.switches-XXXXXXXX.json")
python3 scripts/prod/owner_image_switches.py > "$switches"
while IFS=$'\t' read -r service reference; do
  [[ -n $service ]] || continue
  echo "Owner image changed by the release: $service -> $reference"
  docker pull "$reference"
done < <(python3 -c 'import json,sys; [print(f"{k}\t{v}") for k,v in json.load(open(sys.argv[1])).items()]' "$switches")
python3 scripts/prod/local_image_pins.py --switches "$switches" < "$config" > "$override"
chmod 0600 "$override"
export COMPOSE_FILE="$COMPOSE_FILE:$override"
python3 scripts/prod/compose_env.py run --deployment -- config --format json > "$config"
python3 scripts/prod/local_image_pins.py --check-storage < "$config"
python3 < "$config" -c '
import json,sys
s=json.load(sys.stdin)["services"]
assert "build" in s["voicechat"], "Core must build from the selected checkout"
assert all("build" not in v and v.get("pull_policy")=="never" for k,v in s.items() if k!="voicechat"), "A dependent service would build or pull"
'
echo "Release source verified: $VC_RELEASE_VERSION ${VC_RELEASE_EXPECTED_COMMIT:0:12}; owner images pinned locally, release-moved images: $(python3 -c 'import json,sys; print(", ".join(json.load(open(sys.argv[1]))) or "none")' "$switches")"
# Keep the build attached to the Release Center build step: its stderr (including
# the Docker build log tail) and nonzero exit must arrive before health polling.
# Building images does not replace running containers. The detached launcher's
# --build reuses these layers while retaining its host lock and normal checks.
export VC_APPLICATION_VERSION=$VC_RELEASE_VERSION
export VC_APPLICATION_COMMIT=$VC_RELEASE_EXPECTED_COMMIT
VC_APPLICATION_API_VERSION=$(python3 -c 'import json; print(json.load(open("apps/server/release.json"))["apiVersion"])')
VC_APPLICATION_DATA_VERSION=$(python3 -c 'import json; print(json.load(open("apps/server/release.json"))["dataVersion"])')
export VC_APPLICATION_API_VERSION VC_APPLICATION_DATA_VERSION
python3 scripts/prod/compose_env.py run --deployment -- build voicechat
before_launch=0
VC_WAIT_DEPLOY_PREPARATION=1 /usr/local/bin/voicechat-deploy --operation-id "$operation" --expected-commit "$VC_RELEASE_EXPECTED_COMMIT" --release-version "$VC_RELEASE_VERSION" --release-version-source release-manager
