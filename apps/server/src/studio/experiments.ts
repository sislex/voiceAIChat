import {
  STUDIO_GOALS, type LabExperiment, type LabRun, type StudioMeasurement, type StudioGoal
} from '@voicechat/shared'

type Metrics = StudioMeasurement['metrics']

export function measure(experiment: LabExperiment, runs: LabRun[], threshold: number): StudioMeasurement {
  const total = (value: (run: LabRun) => number | undefined) => {
    let sum = 0
    for (const run of runs) {
      const n = value(run)
      if (n == null) return null
      sum += n
    }
    return sum
  }
  const groups = new Map<string, LabRun[]>()
  for (const run of runs) {
    const group = groups.get(run.taskId) ?? []
    group.push(run)
    groups.set(run.taskId, group)
  }
  const repeated = [...groups.values()].filter(group => group.length > 1)
  const finished = experiment.status === 'finished' && runs.length > 0
  const quality = finished ? runs.filter(r => r.status === 'passed').length / runs.length : null
  const metrics: Metrics = {
    quality,
    stability: finished && repeated.length
      ? repeated.filter(group => group.every(r => r.status === 'passed')).length / repeated.length : null,
    costUsd: total(r => r.result.costUsd),
    durationMs: total(r => r.result.durationMs),
    tokens: total(({ result: r }) => r.inputTokens == null || r.outputTokens == null
      ? undefined : r.inputTokens + r.outputTokens + (r.cacheReadTokens ?? 0)),
    tools: total(r => r.result.toolCalls?.length),
    turns: total(r => r.result.historyMessages == null ? undefined : 1 + r.result.historyMessages)
  }
  return { experiment, runs, metrics, meetsQuality: quality != null && quality >= threshold &&
    runs.every(r => r.status === 'passed' || r.status === 'failed') }
}

export function differences(before: Partial<Metrics>, after: Metrics) {
  const delta = {} as Record<StudioGoal, number | null>
  for (const key of STUDIO_GOALS) {
    const a = before[key], b = after[key]
    delta[key] = a == null || b == null ? null : b - a
  }
  return delta
}
