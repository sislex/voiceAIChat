import { planPreviewCommand } from '../mcp/runProcesses.js'
import { standCommand } from '../kb/standAgent.js'
import { shellQuote } from '../util/shell.js'
import type { GitScript } from './scripts.js'

const setup = String.raw`
set -euo pipefail
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR
export GIT_AUTHOR_NAME=Sislexa GIT_COMMITTER_NAME=Sislexa
export GIT_AUTHOR_EMAIL=plan@sislexa.invalid GIT_COMMITTER_EMAIL=plan@sislexa.invalid
g() { git -c core.hooksPath=/dev/null -c core.fsmonitor=false -c commit.gpgSign=false "$@"; }
fail() { printf '%s\n' "$1" >&2; exit 1; }
[[ $(g rev-parse --is-inside-work-tree) == true ]] || fail 'A Git working tree is required'
prefix=$(g rev-parse --show-prefix)
up=$(g rev-parse --show-cdup)
cd -P -- "$up."
src=$PWD
cd -P -- "$HOME"
parent="$PWD/.sislexa/worktrees/plans"
copy="$parent/$VC_GIT_PLAN"
for dir in "$PWD/.sislexa" "$PWD/.sislexa/worktrees" "$parent" "$copy"; do
  [[ ! -L "$dir" ]] || fail 'Unsafe plan worktree path'
done
cd -- "$src"
base=refs/sislexa/plans/$VC_GIT_PLAN/base
headRef=refs/sislexa/plans/$VC_GIT_PLAN/head
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT

verify() {
  g worktree list --porcelain -z > "$tmp/list"
  found=false
  while IFS= read -r -d '' field; do
    if [[ "$field" == "worktree $copy" ]]; then found=true; fi
  done < "$tmp/list"
  "$found" || fail 'Unregistered plan worktree'
  [[ -f "$copy/.git" && ! -L "$copy/.git" ]] || fail 'Invalid plan worktree'
  common=$(g rev-parse --path-format=absolute --git-common-dir)
  other=$(g -C "$copy" rev-parse --path-format=absolute --git-common-dir)
  [[ "$common" -ef "$other" ]] || fail 'Foreign repository'
  admin=$(g -C "$copy" rev-parse --absolute-git-dir)
  printf '%s\n' "$copy/.git" | cmp -s - "$admin/gitdir" || fail 'Invalid worktree backlink'
  printf '%s\n' "$VC_GIT_PLAN" | cmp -s - "$admin/sislexa-plan" || fail 'Foreign worktree'
  if g -C "$copy" symbolic-ref -q HEAD; then fail 'Expected detached HEAD'; fi
  baseSha=$(g rev-parse --verify "$base^{commit}")
  headSha=$(g rev-parse --verify "$headRef^{commit}")
}

snapshot() (
  export GIT_INDEX_FILE="$tmp/index"
  # Command substitution may clear errexit. Never commit a partial index.
  g read-tree "$1" || exit 1
  g add -A -- . ':(exclude,glob)**/node_modules' ':(exclude,glob)**/node_modules/**' || exit 1
  g write-tree
)
`

const open = String.raw`
if [[ -e "$copy" ]]; then
  verify
else
  parentSha=$(g rev-parse --verify HEAD)
  tree=$(snapshot "$parentSha")
  baseSha=$(g commit-tree "$tree" -p "$parentSha" -m "Plan $VC_GIT_PLAN")
  headSha=$baseSha
  printf 'create %s %s\ncreate %s %s\n' "$base" "$baseSha" "$headRef" "$headSha" | g update-ref --stdin
  if ! g worktree add --quiet --detach "$copy" "$baseSha"; then
    g update-ref -d "$headRef" "$headSha"
    g update-ref -d "$base" "$baseSha"
    exit 1
  fi
  admin=$(g -C "$copy" rev-parse --absolute-git-dir)
  printf '%s\n' "$VC_GIT_PLAN" > "$admin/sislexa-plan"
fi
`
const prepareDirectory = String.raw`
# A previous stage may have replaced a directory with a symlink.
dest=$copy
while IFS= read -r -d / part; do
  dest="$dest/$part"
  [[ ! -L "$dest" ]] || fail 'Unsafe plan subdirectory'
  if [[ ! -d "$dest" ]]; then mkdir -- "$dest"; fi
done <<< "$prefix"

link_modules() {
  from=$1
  dest=$2
  if [[ -L "$dest/node_modules" && $(readlink "$dest/node_modules") == "$from/node_modules" ]]; then
    unlink "$dest/node_modules"
  fi
  [[ -d "$from/node_modules" && ! -e "$dest/node_modules" && ! -L "$dest/node_modules" ]] || return 0
  matched=false
  for lock in package-lock.json npm-shrinkwrap.json yarn.lock pnpm-lock.yaml bun.lock bun.lockb; do
    if [[ -e "$from/$lock" || -e "$dest/$lock" ]]; then
      [[ -f "$from/$lock" && -f "$dest/$lock" ]] || return 0
      cmp -s "$from/$lock" "$dest/$lock" || return 0
      matched=true
    fi
  done
  if "$matched"; then ln -s "$from/node_modules" "$dest/node_modules"; fi
}
link_modules "$src" "$copy"
if [[ -n "$prefix" ]]; then link_modules "$src/$prefix" "$copy/$prefix"; fi
`
const location = String.raw`
printf '%s\0%s\0%s\0%s' "$copy" "$copy/$prefix" "$baseSha" "$headSha" > "$tmp/result"
`

const commit = String.raw`
cd -- "$copy"
tree=$(snapshot "$headSha")
if [[ "$tree" != "$(g rev-parse "$headSha^{tree}")" ]]; then
  next=$(g commit-tree "$tree" -p "$headSha" -m "$VC_GIT_TITLE" -m "Stage: $VC_GIT_STAGE")
  g update-ref "$headRef" "$next" "$headSha"
  g reset --quiet --mixed "$next"
  g diff --no-renames --numstat -z "$headSha" "$next" > "$tmp/stats"
  files=0 additions=0 deletions=0
  while IFS= read -r -d '' record; do
    IFS=$'\t' read -r added removed path <<< "$record"
    files=$((files + 1))
    if [[ "$added" != - ]]; then
      additions=$((additions + added))
      deletions=$((deletions + removed))
    fi
  done < "$tmp/stats"
  printf '%s %s %s %s' "$next" "$files" "$additions" "$deletions" > "$tmp/result"
fi
`

const summary = String.raw`
g diff --no-renames --name-status -z "$baseSha" "$headSha" > "$tmp/names"
g diff --no-renames --numstat -z "$baseSha" "$headSha" > "$tmp/stats"
exec 3< "$tmp/names"
count=0
while IFS= read -r -d '' record; do
  IFS= read -r -d '' status <&3
  IFS= read -r -d '' path <&3
  printf '%s\0%s\0' "$status" "$record"
  count=$((count + 1))
  if (( count > 300 )); then break; fi
done < "$tmp/stats" > "$tmp/result"
`

const stopPreview = `
if [[ -f "$admin/.process-$VC_GIT_PLAN" ]]; then
  export VC_PLAN_ADMIN="$admin"
  ${planPreviewCommand(true)}
  unlink "$admin/.process-$VC_GIT_PLAN"
fi
`

const operations = {
  open: open + stopPreview + prepareDirectory + location,
  stopPreview,
  preview: `
[[ "$(g -C "$copy" rev-parse HEAD)" == "$headSha" && "$headSha" == "$VC_PLAN_TARGET" ]] || fail 'Plan version changed'
cd -P -- "$copy/$prefix"
[[ "$PWD/" == "$copy/"* ]] || fail 'Unsafe preview directory'
export VC_PLAN_ADMIN="$admin"
VC_STAND_PORTS=$( ${standCommand({ op: 'ports' })} )
export VC_STAND_PORTS
${planPreviewCommand(false)} > "$tmp/result"`,
  commit, summary,
  history: 'g rev-list --reverse --first-parent "$baseSha..$headSha" > "$tmp/result"',
  paths: 'g diff --no-renames --name-only -z "$headSha^" "$headSha" > "$tmp/result"',
  reset: `if [[ -n "$VC_PLAN_TARGET" && "$VC_PLAN_TARGET" != "$headSha" ]]; then
  g rev-list --first-parent "$baseSha..$headSha" > "$tmp/history"
  [[ "$VC_PLAN_TARGET" == "$baseSha" ]] || grep -Fxq -- "$VC_PLAN_TARGET" "$tmp/history" || fail 'Foreign plan commit'
  g update-ref "$headRef" "$VC_PLAN_TARGET" "$headSha"
  headSha=$VC_PLAN_TARGET
fi
g -C "$copy" reset --quiet --hard "$headSha"
g -C "$copy" clean -qfd` + prepareDirectory,
  diff: `g --literal-pathspecs diff --no-renames --no-ext-diff --no-textconv --no-color "$baseSha" "$headSha" -- "$VC_GIT_PATH" > "$tmp/result"`,
  close: String.raw`if [[ -n "${"$"}{VC_EXPECT_BASE:-}" ]]; then
  [[ "$baseSha" == "$VC_EXPECT_BASE" && "$headSha" == "$VC_EXPECT_HEAD" ]] || fail 'Plan commits changed'
fi
${stopPreview}
g worktree remove --force "$copy"
printf 'delete %s %s\ndelete %s %s\n' "$base" "$baseSha" "$headRef" "$headSha" | g update-ref --stdin`
}

// Leave room for base64 expansion below the machine's exec output limit.
export const PAGE_BYTES = 100 * 1024

export function planScript(planId: string, operation: keyof typeof operations, env: Record<string, string>, page: number): GitScript {
  const script = [
    setup,
    operation === 'open' ? '' : 'verify',
    ': > "$tmp/result"',
    operations[operation],
    'printf "\\n==PLAN==\\n"',
    `dd if="$tmp/result" bs=${PAGE_BYTES} count=1 skip="$VC_GIT_PAGE" 2>/dev/null | base64 | tr -d '\\n'`,
    'printf "\\n==END==\\n"'
  ].join('\n')
  return {
    script: 'bash -c ' + shellQuote(script),
    env: { ...env, VC_GIT_PLAN: planId, VC_GIT_PAGE: String(page) }
  }
}
