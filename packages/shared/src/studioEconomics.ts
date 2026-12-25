export interface StudioEconomyAttempt {
  durationMs: number
  tokens: number
  calls: number
  costRub: number | null
  passed: boolean
}

/** Both arms share one test context. Recovery attempts follow the initial attempt. */
export interface StudioEconomyPair {
  testId: string
  model: string
  tariffId: string | null
  criteriaId: string
  mandatory: boolean
  withoutSkill: StudioEconomyAttempt[]
  withSkill: StudioEconomyAttempt[]
}

export const STUDIO_EXPENSE_KINDS = ['creation', 'testing', 'storage', 'maintenance'] as const
export type StudioExpenseKind = typeof STUDIO_EXPENSE_KINDS[number]

export interface StudioEconomyPeriod {
  month: string
  runs: number
  expenses: Array<{ componentId: string; kind: StudioExpenseKind; rub: number }>
}

export interface StudioEconomyRequest {
  items: Array<{ itemId: string; pairs: StudioEconomyPair[]; forecast: StudioEconomyPeriod[] }>
  events: Array<{ taskId: string; route: 'program' | 'small' | 'strong' | 'fallback' }>
}

export interface StudioEconomyMetrics {
  durationMs: number
  tokens: number
  calls: number
  attempts: number
  failures: number
  recoveries: number
  successRate: number
  costRub: number | null
}

export interface StudioEconomyItem {
  itemId: string
  sampleSize: number
  withoutSkill: StudioEconomyMetrics
  withSkill: StudioEconomyMetrics
  unknownTariff: boolean
  actualSavingsRub: number | null
  savingsPerRunRub: number | null
  qualityWarning: boolean
  mandatoryFailed: boolean
  recommended: boolean
  forecast: {
    periods: Array<{
      month: string
      runs: number
      expenses: Record<StudioExpenseKind, number>
      grossRub: number | null
      netRub: number | null
      cumulativeRub: number | null
    }>
    netRub: number | null
    paybackMonth: string | null
  }
}

export interface StudioEconomyReport {
  items: StudioEconomyItem[]
  rankings: { profitable: string[]; unprofitable: string[]; promising: string[] }
  replacement: {
    tasks: number
    programPercent: number
    smallPercent: number
    fallbackPercent: number
    fallbackTasks: number
  }
}
