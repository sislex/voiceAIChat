import { isDeepStrictEqual } from 'node:util'
import {
  DEFAULT_BLOCK_ORDER, type LabExperiment, type LabRun, type LabRunResult, type SharedMode,
  type StudioModeCompatibility, type StudioModeConfirmation, type StudioModeEvidence,
  type StudioModePreview, type StudioModeSelection
} from '@voicechat/shared'
import { digest } from '../turnSnapshots.js'

export const pin = ({ id, version }: SharedMode) => ({ id, version })

export function modeSnapshot(mode: SharedMode, environment: Record<string, string>) {
  const hash = (value: unknown) => digest(JSON.stringify(value))
  const dependencies: Record<string, string> = {
    ...environment,
    mode: hash([mode.name, mode.assistantMode, mode.model, mode.instructions, mode.options, mode.parent]),
    context: hash(mode.disabled),
    order: hash(mode.blockOrder ?? DEFAULT_BLOCK_ORDER),
    dispatcher: hash(mode.capabilities?.dispatcher ?? null)
  }
  for (const kind of ['instructions', 'skills', 'scenarios'] as const) {
    for (const item of mode.capabilities?.[kind] ?? []) dependencies[kind + ':' + item.id] = hash(item)
  }
  return { ...pin(mode), dependencies }
}

export function comparisonHash(experiment: LabExperiment, runs: LabRun[], runIds: string[]) {
  const selected = new Set(runIds)
  const results = runs.filter(run => selected.has(run.id)).sort((a, b) => a.id.localeCompare(b.id))
  return digest(JSON.stringify([experiment.status, experiment.spec, results]))
}

type Snapshot = NonNullable<LabRunResult['modeSnapshot']>

export function comparisonDependencies(main: Snapshot, adaptation: Snapshot) {
  const dependencies: Record<string, string> = {}
  for (const [prefix, snapshot] of [['main', main], ['adaptation', adaptation]] as const) {
    for (const [key, hash] of Object.entries(snapshot.dependencies)) dependencies[prefix + ':' + key] = hash
  }
  return dependencies
}

export function verifiedModeRuns(experiment: LabExperiment, runs: LabRun[], id: string, mode: SharedMode,
  environment: Record<string, string>) {
  const { spec } = experiment
  if (experiment.status !== 'finished' || !spec.tasks.length || spec.tasks.some(task => !task.checks.length)) return null
  const runIds: string[] = []
  const variant = spec.variants.find(v => v.id === id)
  if (!variant || variant.sharedModeId !== mode.id || variant.assistantMode !== mode.assistantMode ||
      variant.extraInstructions || variant.capabilities || variant.disabledContext?.length) return null
  const snapshot = modeSnapshot(mode, environment)
  const matching = runs.filter(run => run.variantId === id)
  if (matching.length !== spec.tasks.length * (spec.repeats ?? 1)) return null
  const models = new Set<string>()
  for (const task of spec.tasks) {
    for (let attempt = 1; attempt <= (spec.repeats ?? 1); attempt++) {
      const run = matching.find(r => r.taskId === task.id && r.attempt === attempt)
      if (!run || run.source || run.experimentId !== experiment.id || run.status !== 'passed' || run.result.error ||
          !run.result.model || !isDeepStrictEqual(snapshot, run.result.modeSnapshot) ||
          run.result.checks?.length !== task.checks.length || run.result.checks.some(c => !c.passed)) return null
      models.add(run.result.model)
      runIds.push(run.id)
    }
  }
  const model = variant.provider + ':' + variant.model
  if (models.size !== 1 || (mode.model && mode.model !== model)) return null
  return { runIds, snapshot, model, resolved: [...models][0]!, target: variant.execTarget }
}

export function confirmComparison(input: StudioModeConfirmation, experiment: LabExperiment, runs: LabRun[],
  main: SharedMode, adaptation: SharedMode, environment: Record<string, string>): StudioModeEvidence | null {
  const { spec } = experiment
  if (experiment.status !== 'finished' || !spec.tasks.length || spec.tasks.some(task => !task.checks.length) ||
      main.id === adaptation.id || main.assistantMode !== adaptation.assistantMode || main.archived || adaptation.archived) return null
  const runIds: string[] = []
  const verify = (id: string, mode: SharedMode) => {
    const result = verifiedModeRuns(experiment, runs, id, mode, environment)
    if (result) runIds.push(...result.runIds)
    return result
  }
  const base = verify(input.mainVariantId, main)
  const candidate = verify(input.adaptationVariantId, adaptation)
  if (!base || !candidate || base.model === candidate.model || base.resolved === candidate.resolved ||
      base.target !== candidate.target) return null
  const { revision, ...confirmation } = input
  return { ...confirmation, main: pin(main), adaptation: pin(adaptation), mainModel: base.model,
    resolvedMainModel: base.resolved, resolvedModel: candidate.resolved,
    comparisonHash: comparisonHash(experiment, runs, runIds),
    rule: adaptation.options.requireMachine ? { ...input.rule, requireMachine: true } : input.rule,
    model: candidate.model, runIds, dependencies: comparisonDependencies(base.snapshot, candidate.snapshot) }
}

export function selectMode(view: StudioModeCompatibility, input: StudioModePreview): StudioModeSelection {
  const item = view.adaptations.find(row => row.model === input.model)
  const selected = view.main
  if (!item) return { selected, reason: 'main' }
  if (item.status === 'stale') return { selected, reason: 'stale' }
  if (!item.rule.enabled) return { selected, reason: 'disabled' }
  if ((item.rule.requireMachine && !input.machine) ||
      (item.rule.contains && !input.text.toLowerCase().includes(item.rule.contains.toLowerCase()))) {
    return { selected, reason: 'conditions' }
  }
  return { selected: item.adaptation, reason: 'matched' }
}
