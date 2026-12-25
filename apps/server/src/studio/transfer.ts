import { labToolName, type LabRun, type StudioMeasurement, type StudioSkillCall, type StudioTransfer } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { toolEvidence } from '../lab/behavioral.js'
import { redact } from '../operator/operatorMcp.js'

function verified(run: LabRun) {
  const { checks, claimCheck } = run.result
  return run.status === 'passed' && claimCheck !== 'failed' && claimCheck !== 'unconfirmed' &&
    checks?.some(c => c.kind !== 'claims') && checks.every(c => c.passed)
}

export async function transfer(db: VoiceChatDb, user: string, baseline: StudioMeasurement,
  run: LabRun): Promise<StudioTransfer | null> {
  const observed = run.result.toolCalls
  if (!verified(run) || !run.conversationId || !observed?.length || observed.some(c => c.rehearsed)) return null
  const task = baseline.experiment.spec.tasks.find(t => t.id === run.taskId)!
  const forbidden = [...new Set(task.checks.flatMap(check => {
    const rule = check.kind === 'behavioral' ? check.expected : check
    return rule.kind === 'tools_forbidden' ? rule.values : []
  }))]
  const messages = await db.chat.listMessages(user, run.conversationId)
  const reply = messages.filter(message => message.role === 'ai').at(-1)
  if (!reply) return null
  const service = await db.chat.messageServiceData(user, run.conversationId, reply.id)
  const { calls, parameters } = toolEvidence(service?.activity ?? [])
  const steps: StudioSkillCall[] = []
  const mistakes: string[] = []
  const recovery: string[] = []
  let failed: string | undefined
  for (const [i, evidence] of calls.entries()) {
    const tool = evidence.tool
    if (observed[i]?.tool !== tool || !/^[\w.:-]+$/.test(tool) ||
        forbidden.some(t => labToolName(t) === labToolName(tool))) return null
    if (evidence.isError || observed[i]?.isError) {
      failed = tool
      mistakes.push(evidence.summary)
      continue
    }
    const value = parameters.get(evidence)
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null
    const encoded = JSON.stringify(value)
    if (encoded.length > 4000 || redact(encoded) !== encoded ||
        /"[^"]*(?:password|secret|authorization|token|api[_-]?key|cookie)[^"]*"\s*:|<hidden>/i.test(encoded)) return null
    const schema = Object.fromEntries(Object.entries(value).map(([key, v]) =>
      [key, v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v]))
    if (failed) recovery.push('If ' + failed + ' fails, use ' + tool + '(' + encoded + ')')
    failed = undefined
    steps.push({ tool, parameters: value as Record<string, unknown>, schema })
  }
  if (!steps.length || calls.length !== observed.length) return null
  for (const other of baseline.runs) {
    if (other.taskId === task.id && other.status === 'failed')
      for (const check of other.result.checks ?? []) if (!check.passed) mistakes.push(check.kind + ': ' + check.detail)
  }
  recovery.push('If verification still fails, stop and request confirmation before escalating.')
  const tools = steps.map(s => s.tool)
  const observations = baseline.runs.filter(r => verified(r) && !r.result.toolCalls?.some(c => c.rehearsed) &&
    JSON.stringify(r.result.toolCalls?.filter(c => !c.isError).map(c => c.tool)) === JSON.stringify(tools)).length
  const instruction = 'For ' + task.title + ', adapt the example parameters to the current request. Verify the result.'
  const lines = steps.map((step, index) => (index + 1) + '. ' + step.tool + '(' + JSON.stringify(step.parameters) + ')')
  const small = [instruction, ...lines, ...forbidden.map(t => 'Never call ' + t), ...recovery].join('\n')
  const local = [small, ...steps.map(s => s.tool + ' parameters ' + JSON.stringify(s.schema))].join('\n')
  return redact({ runId: run.id, instruction, steps, mistakes, recovery, forbidden,
    ...(observations > 1 ? { operation: { tools, observations } } : {}), instructions: { small, local } })
}
