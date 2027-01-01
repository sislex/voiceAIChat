export interface DeployTurnOptions {
  countUserTurns?: (operatorId: string) => number
  shipPollMs?: number
  now?: () => number
}

/** Sample again at the deadline, including turns started during the wait. */
export async function waitForDeployTurns(options: DeployTurnOptions, operatorId: string,
  report?: (count: number) => void, cancelled?: () => boolean) {
  const now = options.now ?? Date.now
  const deadline = now() + 15 * 60_000
  while (!cancelled?.()) {
    const count = options.countUserTurns?.(operatorId) ?? 0
    const remaining = deadline - now()
    if (!count || remaining <= 0) return count
    report?.(count)
    await new Promise<void>(resolve => {
      const timer = setTimeout(resolve, Math.min(options.shipPollMs ?? 2_000, remaining))
      timer.unref?.()
    })
  }
  return 0
}
