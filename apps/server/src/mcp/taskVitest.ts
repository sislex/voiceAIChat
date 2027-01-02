// Vitest 2 applies pool environment variables after reading project settings.
// Inspect the checkout on the target without evaluating repository code.
export function withVitestLimit(command: string, limit: number | undefined): string {
  if (!limit || !Number.isSafeInteger(limit) || limit < 1) return command
  const maxima = /(?:--(?:poolOptions\.\w+\.)?max(?:Workers|Threads|Forks)|\bVITEST_MAX_(?:WORKERS|THREADS|FORKS))[=\s]+["']?(\d+)/gi
  let cap = limit
  for (const match of command.matchAll(maxima)) {
    const n = Number(match[1])
    if (n > 0) cap = Math.min(cap, n)
  }
  return String.raw`task_vitest_env() {
  local file cap=${cap}
  for file in package.json vitest.config.* vite.config.* apps/*/vitest.config.* packages/*/vitest.config.* scripts/*vitest*.mjs; do
    if [ -f "$file" ] && [ -r "$file" ]; then set -- "$@" "$file"; fi
  done
  local value
  for value in "$VITEST_MAX_WORKERS" "$VITEST_MAX_THREADS" "$VITEST_MAX_FORKS"; do
    if [[ "$value" =~ ^[1-9][0-9]*$ ]] && [ "$value" -lt "$cap" ]; then cap=$value; fi
  done
  if [ "$#" -gt 0 ]; then
    value=$(awk -v cap="$cap" '
      {
        while (match($0, /max(Workers|Threads|Forks)["\047]?[[:space:]]*([:=][[:space:]]*|[[:space:]]+)/)) {
          $0 = substr($0, RSTART + RLENGTH)
          n = $0 + 0
          if (n < 1) n = 1
          if (n < cap) cap = n
        }
      }
      END { print cap }
    ' "$@") && cap=$value
  fi
  export VITEST_MAX_THREADS="$cap" VITEST_MIN_THREADS=1 VITEST_MAX_FORKS="$cap" VITEST_MIN_FORKS=1
}
task_vitest_env && ${command}`
}
