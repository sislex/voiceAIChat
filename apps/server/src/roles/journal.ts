import type { LlmProvider, PlanRunState, TurnMeta, TurnPlan } from '@voicechat/shared'
import type { PlanStageResult } from '../db/planStageResults.js'
import type { TurnManagerDeps } from '../turns.js'
import { visibleOutput } from './assemble.js'
import type { PlanExecution } from './execute.js'

type Chat = TurnManagerDeps['db']['chat']
interface Snapshot {
  plan: TurnPlan
  planRun: PlanRunState
  usage: TurnMeta
  provider: LlmProvider
  model: string
  execTarget: string | null
  messageId: string
}

function interrupted(snapshot: Snapshot, turnId: string, outputs: Map<string, string>) {
  const { usage, plan, planRun, model } = snapshot
  delete planRun.changes
  const stages = planRun.stages.map(stage => stage.status === 'running' || stage.status === 'waiting'
    ? { ...stage, status: 'cancelled' as const } : stage)
  const meta: TurnMeta = { ...usage, turnId, model, interrupted: true, plan,
    planRun: { ...planRun, stages, status: 'cancelled', costUsd: usage.costUsd ?? planRun.costUsd } }
  const ready = stages.filter(s => s.status === 'done' && outputs.has(s.id))
  const text = ready.filter(s => !ready.some(parent => s.id.startsWith(parent.id + '/')))
    .map(s => s.title + '\n' + visibleOutput(outputs.get(s.id), s.change?.commit)).join('\n\n') || 'Нет готовых результатов.'
  return { text, meta }
}

export async function recoverPlans(chat: Chat) {
  for (const row of await chat.pendingPlans()) {
    const { user_id: userId, conversation_id: conversationId, turn_id: turnId } = row
    try {
      await chat.recoverPlan(turnId, conversationId, async () => {
        const snapshot: Snapshot = JSON.parse(row.snapshot_json)
        const results = await chat.planStageResults(userId, conversationId, turnId)
        const outputs = new Map<string, string>()
        for (const r of results ?? []) if (r.status === 'done' && r.output) outputs.set(r.stageId, r.output)
        const { text, meta } = interrupted(snapshot, turnId, outputs)
        await chat.setTurnQueuePaused(userId, conversationId, true)
        await chat.addMessage(userId, conversationId, 'ai', text, new Date().toTimeString().slice(0, 5),
          snapshot.provider, meta, snapshot.execTarget, undefined, snapshot.messageId)
      })
    } catch (error) {
      console.warn('[roles] Unable to recover plan', turnId, error)
    }
  }
}

export class PlanJournal {
  private snapshot?: Snapshot
  private outputs = new Map<string, string>()
  private stored = new Set<string>()
  private storedSplits = new Set<string>()
  private started = false
  private closed = false
  pending = Promise.resolve()

  constructor(private readonly chat: Chat, private readonly userId: string,
    private readonly conversationId: string, private readonly turnId: string,
    readonly messageId: string, private readonly execTarget: string | null) {}

  async track(location: import('./workspace.js').PlanLocation) {
    await this.chat.beginPlanWorkspace(this.userId, this.conversationId, this.messageId, location)
  }

  markClosed(planId: string) { return this.chat.markWorkspaceClosed(planId) }

  checkpoint(plan: TurnPlan, planRun: PlanRunState, usage: TurnMeta, provider: LlmProvider, model: string,
    { answers, splits }: PlanExecution) {
    if (this.closed) return
    const { chat, userId, conversationId, turnId, messageId, execTarget } = this
    this.snapshot = { plan, planRun, usage: { ...usage }, provider, model, messageId, execTarget }
    const snapshot = JSON.stringify(this.snapshot)
    const results: PlanStageResult[] = []
    for (const stage of planRun.stages) {
      const { id: stageId, parentId, ...fields } = stage
      const split = splits.get(stageId)
      if (!split && (stage.status === 'running' || stage.status === 'waiting')) continue
      const spec = (parentId ? splits.get(parentId) : plan)?.stages.find(s => s.id === stageId.split('/').at(-1))
      if (!spec) continue
      const key = { conversationId, turnId, stageId, type: spec.result.type }
      if (split && !this.storedSplits.has(stageId)) {
        this.storedSplits.add(stageId)
        results.push({ ...key, attempt: 0, status: 'waiting', output: JSON.stringify(split) })
      }
      if (stage.status === 'running' || stage.status === 'waiting' || this.stored.has(stageId)) continue
      this.stored.add(stageId)
      const output = answers.get(stageId)?.output
      if (output) this.outputs.set(stageId, output)
      results.push({ ...key, ...fields, output })
    }
    // Serialize concurrent workers so an older snapshot cannot overwrite a newer one.
    this.pending = this.pending.then(async () => {
      await chat.checkpointPlan(userId, conversationId, turnId, snapshot, results, !this.started)
      this.started = true
    }).catch(error => {
      for (const result of results) {
        const stored = result.status === 'waiting' ? this.storedSplits : this.stored
        stored.delete(result.stageId)
      }
      console.warn('[roles] Unable to checkpoint plan', turnId, error)
    })
  }

  /** The plan gave way to an ordinary answer, so a restart must not publish it. */
  async drop() {
    this.closed = true
    await this.pending
    await this.chat.recoverPlan(this.turnId, this.conversationId, async () => {})
  }

  async interrupt() {
    this.closed = true
    await this.pending
    if (this.snapshot) return interrupted(this.snapshot, this.turnId, this.outputs)
  }
}
