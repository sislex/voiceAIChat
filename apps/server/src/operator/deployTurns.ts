export interface DeployTurn {
  userId: string
  conversationId: string
  startedAt: number
  lastActivityAt: number
}

export interface DeployTurnOptions {
  countUserTurns?: (operatorId: string) => number
  userTurns?: (operatorId: string) => DeployTurn[]
  holdStarts?: () => () => void
  notifyShip?: (userId: string, conversationId: string, message: string) => Promise<void>
  shipPollMs?: number
  now?: () => number
}

/** One «release and deploy» chain of a project. Lives in memory: after the deploy restarts Core the status is read from the journal and the release list. */
export interface ShipState {
  shipId: string; projectId: string; startedAt: number; applications: string[]; coreUi: boolean
  stage: 'core-ui' | 'building' | 'waiting-turns' | 'waiting-decision' | 'deploying' | 'done' | 'failed' | 'ready' | 'cancelled'
  deploy: boolean; operatorId: string; interruptedTurns?: number; cancelledBy?: string
  docker?: string; dockerStarted?: boolean; reused?: Record<string, string>
  cli?: { status: string; sha: string; keptPrevious: boolean }
  trainId?: string; recoveryId?: string; agentId?: string; version?: string; releaseId?: string; error?: string; detail?: string; updatedAt: number
}
export const ships = new Map<string, ShipState>()
export const SHIP_ACTIVE: ReadonlyArray<ShipState['stage']> = ['core-ui', 'building', 'waiting-turns', 'deploying']

export function blockers(options: DeployTurnOptions, operatorId: string) {
  const now = (options.now ?? Date.now)()
  const turns = options.userTurns?.(operatorId).map(({ userId, conversationId, startedAt, lastActivityAt }) =>
    ({ userId, conversationId, startedAt, lastActivityAt, durationMs: Math.max(0, now - startedAt) }))
  const stale = (turn: DeployTurn) => now - turn.lastActivityAt > 10 * 60_000
  return {
    activeTurns: turns?.length ?? options.countUserTurns?.(operatorId) ?? 0,
    waitingTurns: turns?.filter(turn => !stale(turn)) ?? [],
    stalledTurns: turns?.filter(stale) ?? []
  }
}

export const decisionNext = 'Ждёт решения. Заверши ход без опроса статуса. По команде владельца вызови release_deploy с releaseId без новой сборки. Только по явному требованию прервать ответы передай forceReason с причиной.'

/** Sample again at the deadline, including turns started during the wait. */
export async function waitForDeployTurns(options: DeployTurnOptions, operatorId: string,
  report: () => void, cancelled: () => boolean) {
  const now = options.now ?? Date.now
  const deadline = now() + 15 * 60_000
  while (!cancelled()) {
    if (!blockers(options, operatorId).activeTurns) return true
    const remaining = deadline - now()
    if (remaining <= 0) return false
    report()
    await new Promise<void>(resolve => {
      const timer = setTimeout(resolve, Math.min(options.shipPollMs ?? 2_000, remaining))
      timer.unref?.()
    })
  }
  return false
}
