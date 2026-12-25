import { checkActionClaims, type ClaimTool } from './actionClaims.js'
import { redact } from './operator/operatorMcp.js'
import { buildStageSnapshot, toolPayload, type SnapshotDraft } from './turnStageSnapshots.js'
import type { ClaudeLogEntry, LlmClient, TurnStage, TurnStageKind, TurnStageStatus, TurnMeta, TurnUsage } from '@voicechat/shared'

export const bytes = (value?: string | null): number | null =>
  typeof value === 'string' ? Buffer.byteLength(value) : null

type Observation = ReturnType<TurnStages['begin']>
type Failure = 'timeout' | 'invalid_response' | 'missing_result' | 'runner_error' | 'preparation_failed' | 'tool_error'

/** One recorder per admitted turn. Completion order may differ from start order. */
export class TurnStages {
  private readonly writes = new Set<Promise<void>>()
  private closed = false
  private finalUsage?: TurnMeta
  private ordinal = 0
  private readonly calls: ClaimTool[] = []
  private readonly startedAt: number
  private readonly pending = new Map<number, { id?: string; observation: Observation }>()
  private current?: Observation
  private summaryCount = 0

  constructor(
    private readonly conversationId: string,
    private readonly turnId: string,
    private readonly save: (stage: TurnStage, turnStartedAt: number, draft: SnapshotDraft, toolSnapshot?: ReturnType<typeof buildStageSnapshot>) => Promise<void>,
    private readonly track: (write: Promise<void>) => void,
    private readonly now: () => number = Date.now,
    private readonly providerOf: (client: LlmClient) => string | null = () => null,
    private readonly checkpoint?: (usage?: TurnMeta) => Promise<void>
  ) {
    this.startedAt = now()
  }

  begin(kind: TurnStageKind, stageId: string = kind, attempt = 1) {
    const row: TurnStage = {
      conversationId: this.conversationId, turnId: this.turnId, stageId, attempt,
      ordinal: ++this.ordinal, kind, startedAt: this.now(), durationMs: null,
      model: null, provider: null, status: 'completed', errorReason: null,
      inputBytes: null, outputBytes: null, inputTokens: null, outputTokens: null, toolName: null
    }
    const snapshot: SnapshotDraft = {}
    let finished = false
    const usage = (data?: TurnUsage & { model?: string; resolvedModel?: string }) => {
      if (finished || !data) return
      row.inputTokens = data.inputTokens ?? row.inputTokens
      if (kind === 'model') {
        if (data.cacheReadTokens != null) row.cacheReadTokens = data.cacheReadTokens
        if (data.cacheCreationTokens != null) row.cacheCreationTokens = data.cacheCreationTokens
      }
      row.outputTokens = data.outputTokens ?? row.outputTokens
      row.model = data.resolvedModel || (data.model === 'default' && row.model ? row.model : data.model) || row.model
    }
    const finish = (status: TurnStageStatus, reason?: Failure, timed = true) => {
      if (finished) return
      finished = true
      row.status = status
      row.errorReason = reason ?? null
      row.durationMs = timed ? Math.max(0, this.now() - row.startedAt) : null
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
    if (checkpoint) this.track(Promise.all(this.writes).then(() => checkpoint(this.finalUsage)).catch(() => {}))
  }

  main(kind: 'dispatcher' | 'assembly' | 'model') {
    this.current = this.begin(kind)
    return this.current
  }

  summaryBatch() {
    const id = 'summary-' + ++this.summaryCount
    let attempt = 0
    return (client: LlmClient, model: string) => {
      const observation = this.begin('summary', id, ++attempt)
      observation.row.provider = this.providerOf(client)
      observation.row.model = model
      return observation
    }
  }

  activity(entry: ClaudeLogEntry) {
    if (entry.kind === 'tool_use') {
      const observation = this.begin('tool', 'tool-' + (this.ordinal + 1))
      const { row } = observation
      observation.snapshot.input = toolPayload(entry)
      row.toolName = entry.tool ?? null
      row.inputBytes = bytes(entry.detail)
      row.provider = this.current?.row.provider ?? null
      row.model = this.current?.row.model ?? null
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
              observation.finish('error', 'tool_error', false)
            } else if (item?.status !== 'completed' && item?.exit_code !== 0 && item?.result == null) {
              observation.finish('error', 'missing_result', false)
            } else observation.finish('completed', undefined, false)
            return
          }
        } catch { /* Wait for the result event. */ }
      }
      this.pending.set(row.ordinal, { id: entry.toolUseId, observation })
    } else if (entry.kind === 'tool_result') {
      const matches = [...this.pending.values()].filter(item => item.id === entry.toolUseId)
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
      if (failed) observation.finish('error', 'tool_error')
      else if (!observation.snapshot.output?.trim() || /^(null|\[\])$/.test(observation.snapshot.output.trim())) observation.finish('error', 'missing_result', false)
      else observation.finish('completed')
    }
  }

  close(status: 'completed' | 'error' | 'cancelled', output?: string, usage?: TurnMeta, reason?: Failure, answer = output) {
    for (const { observation } of this.pending.values()) {
      if (status === 'cancelled') observation.finish('cancelled')
      else observation.finish('error', 'missing_result', false)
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
    this.capture()
  }
}
