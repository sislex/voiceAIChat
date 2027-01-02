// Vitest 2 applies pool environment variables after reading project settings.
// Inspect the checkout on the target without evaluating repository code.
export function withVitestLimit(command: string, limit: number | undefined): string {
  if (!limit || !Number.isSafeInteger(limit) || limit < 1) return command
  const maxima = /(?:--(?:poolOptions\.\w+\.)?max-?(?:Workers|Threads|Forks)|\bVITEST_MAX_(?:WORKERS|THREADS|FORKS))[=\s]+["']?(\d+)/gi
  let cap = limit
  for (const match of command.matchAll(maxima)) {
    const n = Number(match[1])
    if (n > 0) cap = Math.min(cap, n)
  }
  return String.raw`if task_vitest_cap=$(
  # Keep glob options and positional parameters inside this subshell.
  exec 2>/dev/null
  if command -v setopt >/dev/null; then setopt NONOMATCH; fi
  set -- /dev/null
  for dir in . apps/* packages/*; do
    for file in "$dir"/package.json "$dir"/vitest.config.* "$dir"/vite.config.*; do
      if [ -f "$file" ] && [ ! -L "$file" ] && [ -r "$file" ]; then set -- "$@" "$file"; fi
    done
  done
  for file in scripts/*vitest*.mjs; do
    if [ -f "$file" ] && [ ! -L "$file" ] && [ -r "$file" ]; then set -- "$@" "$file"; fi
  done
  awk -v cap=${cap} '
      function bound(value) {
        if (value ~ /^[1-9][0-9]*$/ && value+0 < cap) cap = value+0
      }
      BEGIN {
        bound(ENVIRON["VITEST_MAX_WORKERS"])
        bound(ENVIRON["VITEST_MAX_THREADS"])
        bound(ENVIRON["VITEST_MAX_FORKS"])
      }
      {
        while (match($0, /(max-?([Ww]orkers|[Tt]hreads|[Ff]orks)|VITEST_MAX_(WORKERS|THREADS|FORKS))["\047]?[[:space:]]*([:=][[:space:]]*|[[:space:]]+)/)) {
          $0 = substr($0, RSTART + RLENGTH)
          sub(/^["\047]/, "")
          # Only literal positive integers bound the budget.
          if (match($0, /^[0-9]+/) && substr($0, RLENGTH + 1) ~ /^([[:space:],;}"\047)]|$)/)
            bound(substr($0, 1, RLENGTH))
        }
      }
      END { print cap }
    ' "$@"
); then
  case "$task_vitest_cap" in
    ''|0*|*[!0-9]*) ;;
    *) export VITEST_MAX_THREADS="$task_vitest_cap" VITEST_MIN_THREADS=1 VITEST_MAX_FORKS="$task_vitest_cap" VITEST_MIN_FORKS=1 ;;
  esac
fi && unset task_vitest_cap && ${command}`
}
