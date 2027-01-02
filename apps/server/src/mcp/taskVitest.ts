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
  exec 2>/dev/null
  # Only descend into workspace roots and scripts. Pass paths directly to awk.
  caps=$(find . -maxdepth 3 \
    \( -type d ! -path . ! -path ./apps ! -path ./packages ! -path ./scripts \
       ! -path './apps/*' ! -path './packages/*' -prune \) -o \
    -type f \( -path './scripts/*vitest*.mjs' -o \
      \( \( ! -path './*/*' -o -path './apps/*/*' -o -path './packages/*/*' \) \
         \( -name package.json -o -name 'vitest.config.*' -o -name 'vite.config.*' \) \) \
    \) -exec awk '
      {
        while (match($0, /(max-?([Ww]orkers|[Tt]hreads|[Ff]orks)|VITEST_MAX_(WORKERS|THREADS|FORKS))["\047]?[[:space:]]*([:=][[:space:]]*|[[:space:]]+)/)) {
          $0 = substr($0, RSTART + RLENGTH)
          sub(/^["\047]/, "")
          # Only literal positive integers bound the budget.
          if (match($0, /^[0-9]+/) && substr($0, RLENGTH + 1) ~ /^([[:space:],;}"\047)]|$)/)
            print substr($0, 1, RLENGTH)
        }
      }
    ' {} +) || exit 1
  # find may run several batches, or none in an empty checkout.
  printf '%s\n' "$caps" | awk -v cap=${cap} '
    function bound(value) {
      if (value ~ /^[1-9][0-9]*$/ && value+0 < cap) cap = value+0
    }
    BEGIN {
      bound(ENVIRON["VITEST_MAX_WORKERS"])
      bound(ENVIRON["VITEST_MAX_THREADS"])
      bound(ENVIRON["VITEST_MAX_FORKS"])
    }
    { bound($0) }
    END { print cap }
  '
); then
  case "$task_vitest_cap" in
    ''|0*|*[!0-9]*) ;;
    *) export VITEST_MAX_THREADS="$task_vitest_cap" VITEST_MIN_THREADS=1 VITEST_MAX_FORKS="$task_vitest_cap" VITEST_MIN_FORKS=1 ;;
  esac
fi && unset task_vitest_cap && ${command}`
}
