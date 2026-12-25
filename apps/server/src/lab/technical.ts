import { Ajv } from 'ajv'
import type { LabCheckOutcome, LabExperiment, LabMcpServer, LabProbe, LabRun, LabTask } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { checkCatalog, revisionsFor, type CatalogEntry } from './checkCatalog.js'

interface Context {
  db: VoiceChatDb
  probeMcp?: (server: LabMcpServer) => Promise<boolean>
}
const validator = new Ajv({ logger: false })
export const technicalOnly = (task: LabTask) => task.checks.length > 0 && task.checks.every(c => c.kind === 'technical')

async function evaluate(probe: LabProbe, item: CatalogEntry, deps: Context, experiment: LabExperiment, now: number) {
  switch (probe.type) {
    case 'tool_schema':
      // Validate against the meta-schema without compiling untrusted input.
      return probe.schema.type === 'object' && validator.validateSchema(probe.schema) === true
    case 'mcp': return await deps.probeMcp?.(probe.server) ?? false
    case 'permission':
      return await deps.db.machines.canUseAgent(experiment.userId, probe.agentId, experiment.spec.projectId) === probe.expected
    case 'data':
      return item.text != null && Buffer.byteLength(item.text) <= probe.maxBytes &&
        (probe.maxAgeMs == null || (item.updatedAt != null && now >= item.updatedAt && now - item.updatedAt <= probe.maxAgeMs))
    case 'condition': return probe.input.includes(probe.contains) === probe.expected
    case 'conflict': {
      const { first, second } = probe
      return first.contains !== second.contains || first.action !== second.action || first.effect === second.effect
    }
  }
}

export async function runTechnical(deps: Context, experiment: LabExperiment, runs: LabRun[], now: () => number) {
  const { tasks } = experiment.spec
  if (!tasks.some(t => t.checks.some(c => c.kind === 'technical'))) return runs
  const catalog = await checkCatalog(deps.db, experiment.userId)
  const pending: LabRun[] = []
  for (const run of runs) {
    const task = tasks.find(t => t.id === run.taskId)!
    const startedAt = now()
    const checks: LabCheckOutcome[] = []
    for (const [index, check] of task.checks.entries()) {
      if (check.kind !== 'technical') continue
      const item = catalog.get(check.itemId)
      const { probe } = check
      let passed = false
      let detail: string = probe.type
      try {
        passed = !!item && await evaluate(probe, item, deps, experiment, startedAt)
      } catch { detail += ': unavailable' }
      const reason = probe.type === 'tool_schema' || probe.type === 'mcp' ? 'tool_defect'
        : probe.type === 'condition' && !probe.expected ? 'false_trigger' : undefined
      checks.push({ kind: check.kind, index, revisions: revisionsFor(check, catalog), passed, detail,
        ...(!passed && reason ? { reason } : {}) })
    }
    const done = technicalOnly(task)
    if (!done) pending.push(run)
    if (!checks.length) continue
    run.result = { ...run.result, checks, costUsd: 0 }
    await deps.db.chat.updateLabRun(run.id, { result: run.result, status: !done ? 'queued'
      : checks.every(c => c.passed) ? 'passed' : 'failed', ...(done ? { startedAt, finishedAt: now() } : {}) })
  }
  return pending
}
