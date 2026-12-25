import type {
  StudioEconomyItem, StudioEconomyMetrics, StudioEconomyPair, StudioEconomyPeriod,
  StudioEconomyReport, StudioEconomyRequest
} from '@voicechat/shared'

const kopecks = (rub: number) => Math.round(rub * 100)
const rubles = (value: number | null) => value === null ? null : value / 100

function measure(pairs: StudioEconomyPair[], arm: 'withSkill' | 'withoutSkill'): StudioEconomyMetrics {
  let durationMs = 0, tokens = 0, calls = 0, attempts = 0, failures = 0, passed = 0
  let cost: number | null = 0
  for (const pair of pairs) {
    for (const attempt of pair[arm]) {
      durationMs += attempt.durationMs
      tokens += attempt.tokens
      calls += attempt.calls
      attempts++
      if (!attempt.passed) failures++
      if (pair.tariffId === null || attempt.costRub === null) cost = null
      else if (cost !== null) cost += kopecks(attempt.costRub)
    }
    if (pair[arm].at(-1)!.passed) passed++
  }
  return { durationMs, tokens, calls, attempts, failures, recoveries: attempts - pairs.length,
    successRate: passed / pairs.length, costRub: rubles(cost) }
}

function project(periods: StudioEconomyPeriod[], savings: number | null, samples: number): StudioEconomyItem['forecast'] {
  let cumulative: number | null = 0
  let paybackMonth: string | null = null
  const rows = [...periods].sort((a, b) => a.month.localeCompare(b.month)).map(period => {
    const expenses = { creation: 0, testing: 0, storage: 0, maintenance: 0 }
    const seen = new Set<string>()
    let total = 0
    for (const entry of period.expenses) {
      if (seen.has(entry.componentId)) continue
      seen.add(entry.componentId)
      total += kopecks(entry.rub)
      expenses[entry.kind] = (kopecks(expenses[entry.kind]) + kopecks(entry.rub)) / 100
    }
    const gross = period.runs === 0 ? 0 : savings === null ? null : Math.round(savings / samples * period.runs)
    const net = gross === null ? null : gross - total
    cumulative = cumulative === null || net === null ? null : cumulative + net
    if (cumulative !== null && cumulative >= 0) paybackMonth ??= period.month
    return { month: period.month, runs: period.runs, expenses, grossRub: rubles(gross),
      netRub: rubles(net), cumulativeRub: rubles(cumulative) }
  })
  return { periods: rows, netRub: rows.length ? rubles(cumulative) : null, paybackMonth }
}

function evaluate({ itemId, pairs, forecast }: StudioEconomyRequest['items'][number]): StudioEconomyItem {
  const withoutSkill = measure(pairs, 'withoutSkill')
  const withSkill = measure(pairs, 'withSkill')
  const savings = withoutSkill.costRub === null || withSkill.costRub === null ? null
    : kopecks(withoutSkill.costRub) - kopecks(withSkill.costRub)
  const mandatoryFailed = pairs.some(p => p.mandatory && !p.withSkill.at(-1)!.passed)
  const qualityWarning = pairs.some(p => p.withoutSkill.at(-1)!.passed && !p.withSkill.at(-1)!.passed)
  return { itemId, sampleSize: pairs.length, withoutSkill, withSkill, unknownTariff: savings === null,
    actualSavingsRub: rubles(savings), savingsPerRunRub: savings === null ? null : savings / pairs.length / 100,
    mandatoryFailed, qualityWarning, recommended: !mandatoryFailed && !qualityWarning && savings !== null && savings > 0,
    forecast: project(forecast, savings, pairs.length) }
}

function replacement(events: StudioEconomyRequest['events']) {
  // A strong call supersedes any partial offload, regardless of event order.
  const priority = { program: 0, small: 1, strong: 2, fallback: 3 }
  const tasks = new Map<string, number>()
  for (const event of events) {
    tasks.set(event.taskId, Math.max(tasks.get(event.taskId) ?? 0, priority[event.route]))
  }
  const counts = [...tasks.values()]
  const count = (level: number) => counts.filter(v => v === level).length
  const percent = (level: number) => tasks.size ? count(level) * 100 / tasks.size : 0
  return { tasks: tasks.size, programPercent: percent(priority.program), smallPercent: percent(priority.small),
    fallbackPercent: percent(priority.fallback), fallbackTasks: count(priority.fallback) }
}

export function studioEconomics(request: StudioEconomyRequest): StudioEconomyReport {
  const items = request.items.map(evaluate)
  const id = (item: StudioEconomyItem) => item.itemId
  return { items, replacement: replacement(request.events), rankings: {
    profitable: items.filter(i => i.recommended).sort((a, b) => b.actualSavingsRub! - a.actualSavingsRub!).map(id),
    unprofitable: items.filter(i => (i.actualSavingsRub ?? 0) < 0)
      .sort((a, b) => a.actualSavingsRub! - b.actualSavingsRub!).map(id),
    promising: items.filter(i => i.recommended && (i.forecast.netRub ?? 0) > 0)
      .sort((a, b) => b.forecast.netRub! - a.forecast.netRub!).map(id)
  } }
}
