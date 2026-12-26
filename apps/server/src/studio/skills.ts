import { createHash } from 'node:crypto'
import { labClaimsPass, runLabChecks, type StudioSkillMethod, type StudioSkillMetrics,
  type StudioSkillRevision, type StudioSkillMatch, type LabTask } from '@voicechat/shared'
import { studioComponentChoices, type StudioRecurringGroup, type StudioRecurringRequest } from '@voicechat/shared'
import { experience } from './experience.js'
import type { VoiceChatDb } from '../db/database.js'

export interface Trial {
  run: string
  experiment: string
  task: string
  model: string
  passed: boolean
  cost: number | null
  expected: string
}

export interface Skill extends StudioSkillRevision {
  kind: 'private' | 'review'
  owner: string
  tenant: string
  actor: string
  aggregates: boolean
  trials: Trial[]
  sources: Array<{ knowledgeId: string; version: number }>
  excludedTasks: string[]
  sourceTenant?: string
  origin?: { id: string; version: number }
}

export function instructions(m: StudioSkillMethod) {
  return [
    'Goal: ' + m.goal + ' ' + m.input + '. Return a ' + m.output + '.',
    'Steps: ' + m.algorithm.join(' then ') + '.',
    'Tools: ' + (m.tools.join(', ') || 'none') + '.',
    'Conditions: ' + (m.conditions.join(', ') || 'any') + '.'
  ].join('\n')
}

const digest = (value: string) => createHash('sha256').update(value.trim().toLowerCase().replace(/\s+/gu, ' ')).digest('hex')

// Re-evaluate only literal checks, never user-supplied regular expressions.
function independent(task: LabTask, answer: string) {
  const checks = task.checks.filter(c => c.kind === 'contains' || c.kind === 'not_contains')
  if (!checks.some(c => c.kind === 'contains' && c.values.some(value => value.trim()))) return null
  return { expected: digest(JSON.stringify(checks)), passed: runLabChecks(checks, answer, []).passed }
}

export async function evidence(db: VoiceChatDb, user: string, experiment: string, text: string) {
  const lab = await db.chat.getLabExperiment(user, experiment)
  if (!lab || lab.spec.projectId) return null
  const { tasks, variants, rehearsal } = lab.spec
  if (lab.status !== 'finished' || rehearsal || !tasks.length || !variants.length ||
      new Set(tasks.map(t => t.id)).size !== tasks.length || new Set(variants.map(v => v.id)).size !== variants.length ||
      variants.some(v => v.extraInstructions?.trim() !== text || v.sharedModeId || v.capabilities) ||
      tasks.some(t => t.history?.length || !t.prompt.trim())) return []
  const runs = await db.chat.listLabRuns(experiment)
  const trials: Trial[] = []
  for (const { id, status, result, source, taskId, variantId } of runs) {
    const task = tasks.find(t => t.id === taskId)
    const variant = variants.find(v => v.id === variantId)
    if (!task || !variant || source || !result.answer?.trim() || result.historyMessages ||
        result.toolCalls?.some(call => call.rehearsed) || !result.model?.trim() ||
        !['passed', 'failed'].includes(status) || result.error) return []
    const control = independent(task, result.answer)
    if (!control) return []
    const passed = status === 'passed' && control.passed && labClaimsPass(result.claimCheck) &&
      task.checks.every((c, i) => result.checks?.[i]?.kind === c.kind && result.checks[i].passed)
    trials.push({ run: id, experiment, task: digest(task.prompt), model: result.model.trim().toLowerCase(),
      passed, expected: control.expected, cost: result.costUsd != null && result.costUsd >= 0 ? result.costUsd : null })
  }
  return trials
}

export function metrics(rows: Trial[]): StudioSkillMetrics {
  return { trials: rows.length, coverage: new Set(rows.filter(r => r.passed).map(r => r.task)).size,
    quality: rows.length ? rows.filter(r => r.passed).length / rows.length : null,
    costUsd: rows.length && rows.every(r => r.cost != null)
      ? rows.reduce((sum, r) => sum + (r.cost ?? 0), 0) / rows.length : null }
}

const similarity = (a: number | null, b: number | null) =>
  a == null || b == null ? null : a === b ? 1 : Math.min(a, b) / Math.max(a, b)

export function overlap(a: string[], b: string[]) {
  const union = new Set([...a, ...b])
  return union.size ? a.filter(x => b.includes(x)).length / union.size : 1
}

export function match(method: StudioSkillMethod, data: StudioSkillMetrics, row: Skill): StudioSkillMatch {
  const other = row.method
  return { id: row.id, scores: {
    goal: Number(method.goal === other.goal), input: Number(method.input === other.input),
    output: Number(method.output === other.output),
    algorithm: Number(method.algorithm.join() === other.algorithm.join()),
    conditions: overlap(method.conditions, other.conditions), tools: overlap(method.tools, other.tools),
    coverage: similarity(data.coverage, row.metrics.coverage),
    quality: similarity(data.quality, row.metrics.quality), price: similarity(data.costUsd, row.metrics.costUsd)
  } }
}

export function analogues(method: StudioSkillMethod, data: StudioSkillMetrics, rows: Skill[]) {
  return rows.map(row => match(method, data, row)).filter(({ scores: s }) => s.goal && s.input && s.output)
    .sort((a, b) => b.scores.algorithm + b.scores.tools + b.scores.conditions -
      a.scores.algorithm - a.scores.tools - a.scores.conditions)
}

export async function journalError(db: VoiceChatDb, user: string, experiment: string) {
  const runs = await db.chat.listLabRuns(experiment)
  for (const run of runs) {
    if (!run.conversationId) return 'missing_run_conversation'
    const data = await db.chat.studioObservations(user, run.conversationId)
    if (!data) return 'missing_run_conversation'
    const result = experience(run.conversationId, data.rows, data.corrections, 0, run)
    if (result.examples.at(-1)?.outcome !== 'success') return 'unsuccessful_run_journal'
  }
  return runs.length ? null : 'missing_run_conversation'
}

export async function recurring(db: VoiceChatDb, user: string, observations: StudioRecurringRequest['observations'],
  skills: Skill[]) {
  const groups = new Map<string, StudioRecurringGroup>()
  const seen = new Set<string>()
  const conversations = new Map<string, Awaited<ReturnType<typeof db.chat.studioObservations>>>()
  for (const { conversationId, turnId, method } of observations) {
    if (!conversationId) continue
    const turn = JSON.stringify([conversationId, turnId])
    if (seen.has(turn)) continue
    seen.add(turn)
    if (!conversations.has(conversationId)) {
      conversations.set(conversationId, await db.chat.studioObservations(user, conversationId))
    }
    const stages = conversations.get(conversationId)?.rows.filter(s => s.turnId === turnId)
    if (!stages?.length) return null
    const latest = stages.reduce((n, s) => Math.max(n, s.attempt), 0)
    const { goal, input, output } = method
    const key = [goal, input, output].join(' ')
    let group = groups.get(key)
    if (!group) {
      const match = analogues(method, metrics([]), skills.filter(s => s.state !== 'rejected'))[0]
      group = { goal, input, output, frequency: 0, unresolved: [],
        decision: !match ? 'new' : skills.some(s => s.id === match.id && s.text === instructions(method)) ? 'reuse' : 'extend',
        skillId: match?.id ?? null,
        component: output === 'total' && method.algorithm.includes('sum')
          ? studioComponentChoices.computation : studioComponentChoices.actions }
      groups.set(key, group)
    }
    group.frequency++
    if (group.decision === 'reuse' && !skills.some(s => s.id === group.skillId && s.text === instructions(method))) {
      group.decision = 'extend'
    }
    for (const stage of stages) {
      if (stage.attempt === latest && (stage.status !== 'completed' || stage.claimCheck === 'failed' ||
          stage.claimCheck === 'unconfirmed') && !group.unresolved.includes(stage.kind)) group.unresolved.push(stage.kind)
    }
  }
  return [...groups.values()].filter(g => g.frequency >= 2).sort((a, b) => b.frequency - a.frequency)
}

export function contradictions(rows: Trial[]) {
  return rows.filter(a => rows.some(b => a.task === b.task && (a.expected !== b.expected || a.passed !== b.passed)))
}

// Run a second, independent cross-check against the opposite experiment's controls.
export async function crossCheck(db: VoiceChatDb, user: string, conflicts: Trial[]) {
  const controls = new Map<string, LabTask>()
  const answers = new Map<string, string>()
  for (const id of new Set(conflicts.map(t => t.experiment))) {
    const lab = await db.chat.getLabExperiment(user, id)
    if (!lab || lab.spec.projectId) continue
    for (const run of await db.chat.listLabRuns(id)) {
      const task = lab.spec.tasks.find(t => t.id === run.taskId)
      if (task && run.result.answer) {
        controls.set(run.id, task)
        answers.set(run.id, run.result.answer)
      }
    }
  }
  return conflicts.map(a => {
    const other = conflicts.find(b => b.task === a.task && (b.expected !== a.expected || b.passed !== a.passed))
    const task = other && controls.get(other.run)
    const answer = answers.get(a.run)
    const result = task && answer ? independent(task, answer) : null
    return 'cross-check:' + a.run + ':' + (result ? result.passed ? 'pass' : 'fail' : 'unavailable')
  })
}
