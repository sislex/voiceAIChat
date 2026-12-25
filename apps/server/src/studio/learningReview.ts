import { labClaimsPass, runLabChecks, type LabCheck, type LabRun, type StudioAttempt,
  type StudioLearningReview, type TurnSnapshot } from '@voicechat/shared'
import { learningSummary } from './learningSources.js'

interface LabEvidence {
  run: LabRun
  checks: LabCheck[]
  rehearsal: boolean
}

export function learningReview(ref: StudioAttempt, snapshot: TurnSnapshot, lab: LabEvidence | null): StudioLearningReview {
  const summary = learningSummary(ref, snapshot)
  const after = snapshot.after
  const model = after?.events.find(event => event.kind === 'model' && event.attempt === ref.attempt)
  const claimCheck = model?.claimCheck ?? null
  const controls: StudioLearningReview['controls'] = []
  const journalStageIds: string[] = []
  function decision(reason: StudioLearningReview['reason']): StudioLearningReview {
    return { ...summary, claimCheck, controls, journalStageIds, reason,
      status: reason === 'journal' || reason === 'independent' ? 'confirmed' : 'pending' }
  }

  if (!after?.response.trim()) return decision('no_answer')
  if (!snapshot.complete || after.status !== 'completed' || after.reason || model?.status !== 'completed' ||
      model.errorReason || after.truncated) return decision('incomplete')

  if (lab) {
    const { status, result } = lab.run
    if (lab.rehearsal || result.toolCalls?.some(call => call.rehearsed) || result.error ||
        (status !== 'passed' && status !== 'failed') || result.answer?.trim() !== after.response.trim()) {
      return decision('incomplete')
    }
    for (const [index, criterion] of lab.checks.entries()) {
      const recorded = result.checks?.[index]
      if (!recorded || recorded.kind !== criterion.kind) return decision('incomplete')
      // Compare against the task specified before execution. Never evaluate arbitrary regexes again.
      const current = criterion.kind === 'contains' || criterion.kind === 'not_contains'
        ? runLabChecks([criterion], after.response, []).results[0] : recorded
      controls.push({ criterion, passed: recorded.passed && current.passed, detail: recorded.detail || current.detail })
    }
  }

  if (!labClaimsPass(claimCheck) || (lab && !labClaimsPass(lab.run.result.claimCheck)) ||
      model.claims?.some(claim => claim.verdict !== 'confirmed')) return decision('unsupported_claim')

  if (claimCheck === 'confirmed') {
    if (!model.claims?.length) return decision('unsupported_claim')
    for (const { stageId } of model.claims) {
      const event = after.events.find(row => row.kind === 'tool' && row.stageId === stageId && row.attempt === ref.attempt)
      const call = after.calls.find(row => row.stageId === stageId)
      if (!event || event.status !== 'completed' || event.errorReason || !call || call.truncated ||
          call.tool !== event.toolName || !call.result.trim() || /^(null|\[\])$/.test(call.result.trim())) {
        return decision('unsupported_claim')
      }
      if (!journalStageIds.includes(event.stageId)) journalStageIds.push(event.stageId)
    }
  }

  const failed = controls.some(control => !control.passed) || lab?.run.status === 'failed' ||
    lab?.run.result.checks?.some(check => !check.passed)
  if (failed) return decision(journalStageIds.length || controls.some(control => control.passed) ? 'conflict' : 'failed_check')
  if (journalStageIds.length) return decision('journal')
  // Absence of forbidden words, tool activity and the claims diagnostic alone prove no answer.
  const positive = controls.some(({ criterion }) => criterion.kind === 'contains' &&
    criterion.values.some(value => value.trim().length > 0))
  return decision(positive ? 'independent' : 'no_evidence')
}
