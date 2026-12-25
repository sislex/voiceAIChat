import { LAB_PARALLEL, type LabExperimentSpec, type LabLane, type LabRun, type LabWaitReason } from '@voicechat/shared'
import { estimateLab } from './estimate.js'

export interface LabLimits {
  lanes?: Partial<Record<LabLane, number>>
  machine?: number
}

export class Hardware {
  private readonly running = new Map<string, number>()
  constructor(private readonly limits: LabLimits = {}) {}

  lane(lane: LabLane, spec?: LabExperimentSpec) {
    const configured = this.limits.lanes?.[lane]
    if (lane === 'gemma' && spec?.localParallel != null)
      return Math.min(spec.localParallel, configured ?? Infinity)
    return configured ?? LAB_PARALLEL[lane]
  }

  busy(machine: string) {
    // An implicit local target shares the local lane. Cloud calls without a target have no machine.
    if (machine === 'none') return false
    const limit = this.limits.machine ?? 1
    return (this.running.get(machine) ?? 0) >= limit
  }

  change(machine: string, delta: 1 | -1) {
    if (machine === 'none') return
    const count = (this.running.get(machine) ?? 0) + delta
    if (count) this.running.set(machine, count)
    else this.running.delete(machine)
  }
}

const dollars = (value: number) => Math.round(value * 1e12) / 1e12

export class LabBudget {
  private readonly quotes = new Map<string, number>()
  private readonly reservations = new Map<string, number>()
  spent = 0
  reserved = 0

  constructor(private readonly spec: LabExperimentSpec, private readonly history: Parameters<typeof estimateLab>[1]) {}

  private quote(run: LabRun) {
    if (this.spec.budgetUsd == null) return 0
    const key = JSON.stringify([run.taskId, run.variantId])
    if (!this.quotes.has(key)) {
      const tasks = this.spec.tasks.filter(task => task.id === run.taskId)
      const variants = this.spec.variants.filter(variant => variant.id === run.variantId)
      this.quotes.set(key, estimateLab({ ...this.spec, tasks, variants, repeats: 1 }, this.history).costUsd)
    }
    return this.quotes.get(key)!
  }

  blocked(run: LabRun): LabWaitReason | undefined {
    const limit = this.spec.budgetUsd
    if (limit == null) return
    const needed = dollars(this.spent + this.quote(run))
    if (needed > limit) return 'budget_exhausted'
    if (dollars(needed + this.reserved) > limit) return 'budget_reserved'
  }

  reserve(run: LabRun) {
    const amount = this.quote(run)
    this.reservations.set(run.id, amount)
    this.reserved = dollars(this.reserved + amount)
  }

  settle(run: LabRun, cost?: number) {
    if (!this.reservations.has(run.id)) return
    this.reserved = dollars(this.reserved - this.reservations.get(run.id)!)
    this.reservations.delete(run.id)
    if (cost != null && Number.isFinite(cost) && cost > 0) this.spent = dollars(this.spent + cost)
  }
}

/** A retry has its own sandbox and journal row, but keeps the planned repetition number. */
export function retryRun(run: LabRun, queuedAt: number): LabRun {
  return { ...run, id: '', status: 'queued', outcome: null, startedAt: null, finishedAt: null, conversationId: null,
    result: { queuedAt, retryOf: run.id, machineId: run.result.machineId,
      ...(run.result.checks ? { checks: structuredClone(run.result.checks) } : {}) } }
}
