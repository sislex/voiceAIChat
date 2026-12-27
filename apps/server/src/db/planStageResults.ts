import type { PlanStageState, StageDataType } from '@voicechat/shared'
import { redact } from '../operator/operatorMcp.js'

export interface PlanStageResult extends Pick<PlanStageState,
  'attempt' | 'status' | 'summary' | 'missing' | 'error' | 'costUsd' | 'startedAt' | 'durationMs'> {
  conversationId: string
  turnId: string
  stageId: string
  type: StageDataType
  output?: string
}

// Share one UTF-8 budget across worker-controlled fields. Mask before slicing.
export function boundedResult(result: PlanStageResult, remaining: number) {
  let truncated = false
  function field(raw?: string) {
    if (raw == null) return null
    const bytes = Buffer.from(redact(raw))
    let end = bytes.length
    if (end > remaining) {
      truncated = true
      end = remaining
      while (end && (bytes[end]! & 0xc0) === 0x80) end--
    }
    remaining -= end
    return bytes.toString('utf8', 0, end)
  }
  const summary = field(result.summary)
  const output = field(result.output)
  const error = field(result.error)
  const missing: string[] = []
  if (result.missing) {
    remaining -= 2
    for (const item of result.missing) {
      const safe = redact(item)
      remaining -= Buffer.byteLength(JSON.stringify(safe)) + (missing.length ? 1 : 0)
      if (remaining < 0) { truncated = true; break }
      missing.push(safe)
    }
  }
  return { summary, output, error, missingJson: result.missing ? JSON.stringify(missing) : null, truncated }
}

export const readyResults = `r.status = 'done' AND NOT EXISTS (
  SELECT 1 FROM plan_stage_results newer WHERE newer.turn_id = r.turn_id
    AND newer.conversation_id = r.conversation_id AND newer.stage_id = r.stage_id AND newer.attempt > r.attempt)`
