import { gitBaseEnv } from './scripts.js'
import { buildShellCommand, shellQuote } from '../util/shell.js'

// Keep the patch on the machine. Only the result (or a bounded preview) crosses exec.
const script = String.raw`
set -euo pipefail
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR
g() { git -c core.hooksPath=/dev/null -c core.fsmonitor=false "$@"; }
cd -P -- "$(g rev-parse --show-cdup)."
tmp=$(mktemp -d)
trap 'rm -f -- "$tmp/raw" "$tmp/patch" "$tmp/base" "$tmp/head" "$tmp/out"; rmdir "$tmp"' EXIT
diffArgs=(--no-ext-diff --no-textconv --no-color --no-renames --src-prefix=a/ --dst-prefix=b/)
g diff --raw --no-abbrev --no-renames -z "$BASE" "$HEAD_SHA" -- > "$tmp/raw"
emit() {
  printf 'PLAN:%s:' "$1"
  dd if="$2" bs=98304 count=1 skip="$PAGE" 2>/dev/null | base64 | tr -d '\n'
  printf ':END\n'
  exit 0
}
scan() {
  : > "$tmp/base"
  : > "$tmp/head"
  while IFS=' ' read -r -d '' before after old new kind && IFS= read -r -d '' file; do
    if [[ "$ACTION" == diff ]]; then
      if [[ "$file" == "$PREVIEW" ]]; then
        g --literal-pathspecs diff "${"$"}{diffArgs[@]}" "$BASE" "$HEAD_SHA" -- "$file" > "$tmp/out"
        emit diff "$tmp/out"
      fi
      continue
    fi
    # Never follow a symlink outside the checkout, including a parent directory.
    parent=$file
    safe=true
    while [[ "$parent" == */* ]]; do
      parent=${"$"}{parent%/*}
      if [[ -L "$parent" || ( -e "$parent" && ! -d "$parent" ) ]]; then safe=false; break; fi
    done
    actual=unsafe
    mode=unsafe
    if "$safe" && [[ ! -L "$file" ]]; then
      if [[ -f "$file" ]]; then
        actual=$(g hash-object --no-filters -- "$file")
        mode=100644
        if [[ -x "$file" ]]; then mode=100755; fi
      elif [[ ! -e "$file" ]]; then
        actual=absent
        mode=000000
      fi
    fi
    before=${"$"}{before#:}
    if [[ "$before" == 000000 ]]; then old=absent; fi
    if [[ "$after" == 000000 ]]; then new=absent; fi
    if [[ "$actual" != "$old" || "$mode" != "$before" || "$after" == 120000 || "$after" == 160000 ]]; then
      printf '%s\0' "$file" >> "$tmp/base"
    fi
    if [[ "$actual" != "$new" || "$mode" != "$after" || "$before" == 120000 || "$before" == 160000 ]]; then
      printf '%s\0' "$file" >> "$tmp/head"
    fi
  done < "$tmp/raw"
}
observe() {
  if [[ ! -s "$tmp/head" ]]; then emit head /dev/null; fi
  if [[ ! -s "$tmp/base" ]]; then emit base /dev/null; fi
  { sort -zu "$tmp/base" "$tmp/head" > "$tmp/out"; }
  emit mixed "$tmp/out"
}
scan
case "$ACTION" in
  diff) emit missing /dev/null ;;
  observe) observe ;;
  apply|base) expected=base; from=$BASE; to=$HEAD_SHA ;;
  revert|head) expected=head; from=$HEAD_SHA; to=$BASE ;;
esac
if [[ -s "$tmp/$expected" || "$ACTION" == "$expected" ]]; then emit "$expected-conflict" "$tmp/$expected"; fi
g diff "${"$"}{diffArgs[@]}" --binary "$from" "$to" -- > "$tmp/patch"
g apply --whitespace=nowarn --check "$tmp/patch"
g apply --whitespace=nowarn "$tmp/patch"
scan
observe
`

export function changeCommand(cwd: string, base: string, head: string, action: string, path: string, page: number) {
  if (![base, head].every(sha => /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha))) throw new Error('Invalid plan commits')
  return buildShellCommand('bash -c ' + shellQuote(script), cwd, {
    ...gitBaseEnv(), BASE: base, HEAD_SHA: head, ACTION: action, PREVIEW: path, PAGE: String(page)
  })
}
