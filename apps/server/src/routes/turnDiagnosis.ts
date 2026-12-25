import type { FastifyInstance } from 'fastify'
import { uid } from '@sislexa/identity/server/users/auth'
import { TURN_DIAGNOSIS_CODES, modelWindowTokens, type ConfirmTurnDiagnosisRequest,
  type LabRun, type TurnDiagnosis, type TurnSnapshot, type TurnStage } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { diagnoseTurn, knowledgeTool, emptySearch, conflict, gap } from '../turnDiagnosis.js'

type Params = { id: string; turnId: string }
const path = '/api/conversations/:id/turns/:turnId/diagnosis'

async function load(db: VoiceChatDb, owner: string, { id, turnId }: Params) {
  const turn = await db.chat.turnStages(owner, id, turnId, true)
  if (!turn?.stages.length) return null
  const lab = await db.chat.labRunForConversation(owner, id, turnId)
  const saved = await db.chat.diagnosisConfirmations(owner, id, turnId)
  const terminal = turn.stages.filter(stage => stage.kind === 'model').at(-1)
  const diagnoses: TurnDiagnosis[] = []
  for (const attempt of new Set(turn.stages.map(stage => stage.attempt))) {
    const stages = turn.stages.filter(stage => stage.attempt === attempt)
    const snapshot = turn.attempts?.some(a => a.attempt === attempt && a.hasSnapshot)
      ? await db.chat.turnSnapshot(owner, id, turnId, attempt) : null
    const final = terminal?.attempt === attempt
    for (const diagnosis of diagnoseTurn(stages, snapshot, final ? lab?.result.checks : undefined)) {
      if (lab) diagnosis.experimentId = lab.experimentId
      const proof = saved.find(row => row.code === diagnosis.code && row.stageId === diagnosis.stageId &&
        row.attempt === attempt && row.itemId === (diagnosis.itemId ?? ''))
      if (proof) {
        diagnosis.confidence = 'confirmed'
        diagnosis.experimentId = proof.experimentId
        diagnosis.replayId = proof.replayId
      }
      diagnoses.push(diagnosis)
    }
  }
  return { diagnoses, lab, terminal, stages: turn.stages }
}

async function resolves(db: VoiceChatDb, owner: string, run: LabRun, controlId: string | null,
  diagnosis: TurnDiagnosis, original: TurnStage, sourceModel: TurnStage) {
  const result = run.result
  if (run.status !== 'passed' || run.finishedAt == null || result.error || result.checks?.some(c => !c.passed) ||
      result.claimCheck === 'failed' || result.claimCheck === 'unconfirmed') return false
  const calls = result.toolCalls ?? []
  if (calls.some(call => call.isError)) return false
  const turn = run.conversationId && controlId ? await db.chat.turnStages(owner, run.conversationId, controlId, true) : null
  const model = turn?.stages.filter(s => s.kind === 'model').at(-1)
  if (model && model.status !== 'completed') return false
  let snapshot: TurnSnapshot | null = null
  if (model) snapshot = await db.chat.turnSnapshot(owner, model.conversationId, model.turnId, model.attempt)
  const stages = turn?.stages.filter(stage => stage.attempt === model?.attempt) ?? []
  if (diagnoseTurn(stages, snapshot, result.checks).some(d => d.code === diagnosis.code)) return false

  switch (diagnosis.code) {
    case 'wrong_tool':
      return result.claimCheck === 'confirmed' && sourceModel.claims?.some(claim =>
        claim.verdict === 'unconfirmed' && model?.claims?.some(fixed =>
          fixed.verdict === 'confirmed' && fixed.actionClass === claim.actionClass &&
          stages.some(tool => tool.stageId === fixed.stageId && tool.kind === 'tool' &&
            calls.some(call => call.tool === tool.toolName && !call.rehearsed))))
    case 'context_overload': {
      const tokens = (result.inputTokens ?? 0) + (result.cacheReadTokens ?? 0)
      return tokens > 0 && !!result.model && tokens < modelWindowTokens(result.model) * 0.9 &&
        !result.historyTruncated && !snapshot?.before.parameters.historyTruncated
    }
    case 'instruction_skipped':
      return snapshot?.before.blocks.some(block => block.itemIds.includes(diagnosis.itemId!))
    case 'instruction_conflict': {
      if (!snapshot?.after?.response || snapshot.after.truncated || conflict.test(snapshot.after.response) ||
          !snapshot.before.blocks.length) return false
      const source = await db.chat.turnSnapshot(owner, original.conversationId, original.turnId, original.attempt)
      if (!source) return false
      const active = new Set(snapshot.before.blocks.flatMap(block => block.itemIds))
      const previous = new Set(source.before.blocks.flatMap(block => block.itemIds))
      return source.before.items.some(item => item.source === 'instruction' && previous.has(item.id) &&
        (!active.has(item.id) || snapshot.before.items.some(next => next.id === item.id && next.hash !== item.hash)))
    }
    case 'knowledge_gap':
      return !!snapshot?.after?.response && !gap.test(snapshot.after.response) && !snapshot.after.truncated &&
        snapshot.after.calls.some(call => knowledgeTool.test(call.tool ?? '') &&
        call.result.trim() && !emptySearch.test(call.result.trim()) && stages.some(stage => stage.stageId === call.stageId && stage.status === 'completed'))
    case 'connection_failure':
      return original.kind === 'model' ? !!result.answer?.trim() : original.kind === 'tool' &&
        calls.some(call => !call.rehearsed && call.tool === original.toolName && call.isError === false)
    default: return false
  }
}

export function registerTurnDiagnosis(app: FastifyInstance, db: VoiceChatDb) {
  app.get<{ Params: Params }>(path, async (req, reply) => {
    const data = await load(db, uid(req), req.params)
    return data ? data.diagnoses : reply.code(404).send({ error: 'Not found' })
  })

  app.post<{ Params: Params & { code: string }; Body: ConfirmTurnDiagnosisRequest }>(
    path + '/:code/confirm', async (req, reply) => {
      const owner = uid(req)
      const { id, turnId, code } = req.params
      const replayId = req.body?.replayId
      if (!TURN_DIAGNOSIS_CODES.some(value => value === code) || typeof replayId !== 'string' || !replayId.trim())
        return reply.code(400).send({ error: 'Invalid diagnosis or replay' })
      const data = await load(db, owner, req.params)
      if (!data) return reply.code(404).send({ error: 'Not found' })
      const { lab, terminal, stages } = data
      const control = await db.chat.diagnosisControl(owner, replayId)
      if (!control) return reply.code(409).send({ error: 'No matching corrective replay' })
      const { run } = control
      for (const diagnosis of data.diagnoses.filter(d => d.code === code)) {
        if (diagnosis.replayId === replayId) return diagnosis
        if (diagnosis.confidence !== 'hypothesis') continue
        const model = stages.find(s => s.kind === 'model' && s.attempt === diagnosis.attempt)
        const original = stages.find(s => s.stageId === diagnosis.stageId && s.attempt === diagnosis.attempt)
        if (!model || !original || (original.kind !== 'model' && original.kind !== 'tool')) continue
        if (run.source) {
          const source = run.source
          if (source.conversationId !== id || source.turnId !== turnId ||
              source.stageId !== model.stageId || source.attempt !== model.attempt) continue
        } else if (!lab || model !== terminal || lab.id === replayId || run.experimentId !== lab.experimentId ||
          run.taskId !== lab.taskId || run.startedAt == null || lab.finishedAt == null || run.startedAt < lab.finishedAt) continue
        if (!await resolves(db, owner, run, control.turnId, diagnosis, original, model)) continue
        await db.chat.confirmDiagnosis(turnId, diagnosis, replayId)
        return { ...diagnosis, confidence: 'confirmed', replayId, experimentId: run.experimentId }
      }
      return reply.code(409).send({ error: 'No matching corrective replay' })
    })
}
