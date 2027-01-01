import { createHash } from 'node:crypto'
import type { TurnBudget } from './turnRecovery.js'
import { estimateCostUsd, type TurnErrorReason, type RecoveryDecision } from '@voicechat/shared'
import { checkActionClaims, type ClaimTool } from './actionClaims.js'
import { redact } from './operator/operatorMcp.js'
import { buildStageSnapshot, toolPayload, type SnapshotDraft } from './turnStageSnapshots.js'
import type { ClaudeLogEntry, LlmClient, TurnStage, TurnStageKind, TurnStageStatus, TurnMeta } from '@voicechat/shared'

export const bytes = (value?: string | null): number | null =>
  typeof value === 'string' ? Buffer.byteLength(value) : null

type Observation = ReturnType<TurnStages['begin']>
type Failure = TurnErrorReason

/** One recorder per admitted turn. Completion order may differ from start order. */
export class TurnStages {
  private readonly writes = new Set<Promise<void>>()
  private closed = false
  private checkpointWrite?: Promise<void>
  private finalUsage?: TurnMeta
  private ordinal = 0
  private readonly calls: ClaimTool[] = []
  readonly startedAt: number
  private readonly running = new Map<number, TurnStageKind>()
  private readonly tools: import('@voicechat/shared').HttpTurnState['tools'] = []

  progress() {
    return { stage: [...this.running.values()].at(-1) ?? null, tools: this.tools.map(tool => ({ ...tool })) }
  }
  private readonly pending = new Map<number, { id?: string; parent?: Observation; observation: Observation }>()
  private current?: Observation
  private summaryCount = 0

  constructor(
    private readonly conversationId: string,
    private readonly turnId: string,
    private readonly save: (stage: TurnStage, turnStartedAt: number, draft: SnapshotDraft, toolSnapshot?: ReturnType<typeof buildStageSnapshot>) => Promise<void>,
    private readonly track: (write: Promise<void>) => void,
    private readonly now: () => number = Date.now,
    private readonly providerOf: (client: LlmClient) => string | null = () => null,
    private readonly checkpoint?: (usage?: TurnMeta) => Promise<void>,
    readonly budget?: TurnBudget,
    private readonly onClosed?: (usage?: TurnMeta) => Promise<void>,
    private readonly changed?: () => void
  ) {
    this.startedAt = budget?.startedAt ?? now()
  }

  begin(kind: TurnStageKind, stageId: string = kind, attempt = 1, toolName: string | null = null) {
    const row: TurnStage = {
      conversationId: this.conversationId, turnId: this.turnId, stageId, attempt,
      ordinal: ++this.ordinal, kind, startedAt: this.now(), durationMs: null,
      model: null, provider: null, status: 'completed', errorReason: null,
      inputBytes: null, outputBytes: null, inputTokens: null, outputTokens: null, toolName
    }
    this.running.set(row.ordinal, kind)
    const tool = kind === 'tool' ? this.tools.length : undefined
    if (tool !== undefined) this.tools.push({ name: toolName, status: 'running', startedAt: row.startedAt, durationMs: null })
    this.changed?.()
    const snapshot: SnapshotDraft = {}
    let finished = false
    const usage = (data?: TurnMeta) => {
      if (finished || !data) return
      if (kind === 'dispatcher' || kind === 'checker' || kind === 'planner' || kind === 'worker' || kind === 'summary')
        this.budget?.record(stageId + ':' + attempt, data, row.model)
      row.inputTokens = data.inputTokens ?? row.inputTokens
      if (kind === 'model' || kind === 'checker' || kind === 'planner' || kind === 'worker' || kind === 'dispatcher' || kind === 'summary') {
        if (data.cacheReadTokens != null) row.cacheReadTokens = data.cacheReadTokens
        if (data.cacheCreationTokens != null) row.cacheCreationTokens = data.cacheCreationTokens
      }
      row.outputTokens = data.outputTokens ?? row.outputTokens
      row.model = data.resolvedModel || (data.model === 'default' && row.model ? row.model : data.model) || row.model
      if (kind === 'model' && data.costUsd != null) row.costUsd = data.costUsd
      if (kind === 'dispatcher' || kind === 'summary') {
        if (data.costUsd != null) row.costUsd = data.costUsd
        else if (row.inputTokens != null && row.outputTokens != null) {
          row.costUsd = estimateCostUsd(row.model ?? undefined, {
            ...data, inputTokens: row.inputTokens, outputTokens: row.outputTokens,
            cacheReadTokens: row.cacheReadTokens ?? undefined, cacheCreationTokens: row.cacheCreationTokens ?? undefined
          })
        }
      }
    }
    const finish = (status: TurnStageStatus, reason?: Failure, timed = true) => {
      if (finished) return
      finished = true
      row.status = status
      row.errorReason = status === 'cancelled' ? 'cancelled' : reason ?? (status === 'error' ? 'unknown' : null)
      row.recovery ??= row.errorReason ? 'stop' : null
      const rules = snapshot.system || snapshot.rules
      if (kind !== 'tool' && kind !== 'assembly' && rules) row.request = { ...row.request,
        instructions: createHash('sha256').update(rules).digest('hex').slice(0, 8), instructionBytes: Buffer.byteLength(rules) }
      row.durationMs = timed ? Math.max(0, this.now() - row.startedAt) : null
      this.running.delete(row.ordinal)
      if (tool !== undefined) Object.assign(this.tools[tool]!, { status, durationMs: row.durationMs })
      this.changed?.()
      let toolSnapshot: ReturnType<typeof buildStageSnapshot> | undefined
      if (kind === 'tool') {
        try {
          toolSnapshot = buildStageSnapshot(row, snapshot)
          const field = toolSnapshot?.kind === 'tool' ? toolSnapshot.arguments : undefined
          const incomplete = !field || field.truncated || field.redacted
          this.calls.push({ ...row, incomplete, args: incomplete ? undefined : field?.value })
        } catch { this.calls.push({ ...row, incomplete: true }) }
      }
      try {
        const write = this.save({ ...row }, this.startedAt, snapshot, toolSnapshot).catch(() => {})
        this.writes.add(write)
        void write.then(() => this.writes.delete(write))
        this.track(write)
        if (this.closed) this.capture()
      } catch { /* A missing or unavailable storage adapter must not affect the turn. */ }
    }
    return { row, usage, finish, snapshot }
  }

  private capture() {
    const checkpoint = this.checkpoint
    if (checkpoint) {
      this.checkpointWrite = Promise.all(this.writes).then(() => checkpoint(this.finalUsage)).catch(() => {})
      this.track(this.checkpointWrite)
    }
  }

  async checkpointSaved() {
    await this.checkpointWrite
  }

  main(kind: 'dispatcher' | 'planner' | 'assembly' | 'model') {
    this.current = this.begin(kind, kind, this.budget?.attempt ?? 1)
    return this.current
  }

  ensureCurrent() {
    if (!this.current || !this.running.has(this.current.row.ordinal)) this.main('assembly')
  }

  summaryBatch() {
    const id = 'summary-' + (this.budget && this.budget.attempt > 1 ? this.budget.attempt + '-' : '') + ++this.summaryCount
    let attempt = 0
    return (client: LlmClient, model: string) => {
      const observation = this.begin('summary', id, ++attempt)
      observation.row.provider = this.providerOf(client)
      observation.row.model = model
      return observation
    }
  }

  activity(entry: ClaudeLogEntry, parent?: Observation) {
    const source = parent ?? this.current
    if (this.closed) return
    if (entry.kind === 'tool_use') {
      this.budget?.tool()
      const observation = this.begin('tool', 'tool-' + (this.ordinal + 1), source?.row.attempt ?? this.budget?.attempt ?? 1, entry.tool)
      const { row } = observation
      observation.snapshot.input = toolPayload(entry)
      if (parent) {
        row.parentStageId = parent.row.stageId
        row.planStageId = parent.row.planStageId
        row.depth = (parent.row.depth ?? 0) + 1
      }
      row.inputBytes = bytes(entry.detail)
      row.provider = source?.row.provider ?? null
      row.model = source?.row.model ?? null
      // Codex can report a completed item without a separate result event.
      if (!entry.toolUseId) {
        try {
          const event = JSON.parse(entry.raw)
          if (event?.type === 'item.completed') {
            const item = event.item
            observation.snapshot.input = typeof item?.command === 'string'
              ? item.command : JSON.stringify(item?.arguments ?? item?.changes)
            observation.snapshot.output = typeof item?.aggregated_output === 'string'
              ? item.aggregated_output : JSON.stringify(item?.result ?? item?.error)
            row.inputBytes = bytes(observation.snapshot.input)
            row.outputBytes = bytes(observation.snapshot.output)
            if (item?.status === 'failed' || item?.error || item?.result?.isError ||
                (typeof item?.exit_code === 'number' && item.exit_code !== 0)) {
              observation.finish('error', 'tool_failed', false)
            } else if (item?.status !== 'completed' && item?.exit_code !== 0 && item?.result == null) {
              observation.finish('error', 'tool_failed', false)
            } else observation.finish('completed', undefined, false)
            return
          }
        } catch { /* Wait for the result event. */ }
      }
      this.pending.set(row.ordinal, { id: entry.toolUseId, parent, observation })
    } else if (entry.kind === 'tool_result') {
      this.budget?.result()
      const matches = [...this.pending.values()].filter(item => item.parent === parent && item.id === entry.toolUseId)
      if (matches.length !== 1) return
      const { observation } = matches[0]!
      this.pending.delete(observation.row.ordinal)
      observation.snapshot.output = toolPayload(entry)
      observation.row.outputBytes = bytes(entry.detail)
      let failed = false
      try {
        const data = JSON.parse(entry.raw)
        failed = data?.is_error === true || data?.isError === true ||
          (Array.isArray(data?.message?.content) && data.message.content.some(
            (block: { tool_use_id?: string; is_error?: boolean }) =>
              block?.tool_use_id === entry.toolUseId && block?.is_error === true))
      } catch { /* Some clients send only a display string. */ }
      if (failed) observation.finish('error', 'tool_failed')
      else if (!observation.snapshot.output?.trim() || /^(null|\[\])$/.test(observation.snapshot.output.trim())) observation.finish('error', 'tool_failed', false)
      else observation.finish('completed')
    }
  }

  close(status: 'completed' | 'error' | 'cancelled', output?: string, usage?: TurnMeta, reason?: Failure, answer = output,
    recovery?: RecoveryDecision, message?: string) {
    if (this.closed) return
    if (this.budget && status !== 'completed') this.budget.cancellation.abort()
    for (const { observation } of this.pending.values()) {
      if (status !== 'completed') observation.finish('cancelled')
      else observation.finish('error', 'tool_failed', false)
    }
    this.pending.clear()
    if (this.current) {
      const { row, snapshot } = this.current
      if (row.kind === 'model') {
        snapshot.output = output
        if (status === 'completed') {
          try {
            const result = checkActionClaims(redact(answer ?? ''), this.calls)
            row.claimCheck = result.claimCheck
            row.claims = result.claims
          } catch { /* Diagnostics cannot interrupt completion. */ }
        }
        this.calls.length = 0
      }
      if (message) row.errorMessage = redact(message).slice(0, 2048)
      if (recovery) row.recovery = recovery
      row.outputBytes = bytes(output)
      this.current.usage(usage)
      this.current.finish(status, reason)
    }
    if (usage) {
      const { inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens, pricingMode, contextTier,
        costUsd, model, resolvedModel, durationMs } = usage
      this.finalUsage = { inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens, pricingMode,
        contextTier, costUsd, model, resolvedModel, durationMs }
    }
    this.closed = true
    if (this.onClosed) {
      const write = this.onClosed(this.finalUsage).catch(() => {})
      this.writes.add(write)
      this.track(write)
    }
    this.capture()
  }
}
