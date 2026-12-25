import type { StudioUsageRow } from './studioUsage'

export interface ScenarioSummary {
  category: string
  favorite: boolean
  mine: boolean
  models: string[]
  usage30d: Pick<StudioUsageRow, 'avgPerDay' | 'itemCostEstimateUsd' | 'successRate'> | null
  revision: string
  latest: Pick<ScenarioRun, 'id' | 'exampleId' | 'at' | 'passed'> | null
  warning?: 'failed_check' | 'missing_skills' | 'usage_failures'
}

export type ScenarioCriterion =
  | { kind: 'contains' | 'ordered' | 'forbidden'; values: string[] }
  | { kind: 'json'; fields: Record<string, string | number | boolean> }
  | { kind: 'files'; names: string[] }

export interface ScenarioExample {
  id: string
  revision: string
  source: 'original' | 'personal'
  input: string
  expected: string
  checks: ScenarioCriterion[]
  fromRunId?: string
}

export interface StudioCartState {
  quantities: Record<string, number>
  totalCents: number
}
export interface StudioCartStep {
  action: 'add' | 'quantity' | 'reload' | 'remove' | 'clear'
  product?: string
  quantity?: number
  unitCents?: number
  expected: StudioCartState
}

export interface ScenarioRun {
  id: string
  itemId: string
  example: ScenarioExample
  revision: string
  exampleId: string
  mode: 'show' | 'check'
  at: number
  passed: boolean
  results: { kind: string; passed: boolean; detail: string }[]
  conversationId?: string
  messageId?: string
  model?: string
  observations?: StudioCartState[]
}

export interface ScenarioLibrary {
  examples: ScenarioExample[]
  runs: ScenarioRun[]
  cart?: StudioCartStep[]
}

/** A fresh sandbox per execution. Reload preserves only this sandbox's storage. */
export interface StudioCartSession {
  perform(step: Omit<StudioCartStep, 'expected'>): Promise<void>
  read(): Promise<StudioCartState>
  dispose(): Promise<void>
}

/** Presentation may wait for resume or reject on stop. Both paths always release the sandbox. */
export async function executeStudioCart(steps: readonly StudioCartStep[], open: () => Promise<StudioCartSession>,
  present?: (step: Omit<StudioCartStep, 'expected'>, index: number) => Promise<void>): Promise<StudioCartState[]> {
  const session = await open()
  try {
    const observations: StudioCartState[] = []
    for (const [index, { expected: _expected, ...step }] of steps.entries()) {
      await present?.({ ...step }, index)
      await session.perform(step)
      const state = await session.read()
      observations.push({ quantities: { ...state.quantities }, totalCents: state.totalCents })
    }
    return observations
  } finally {
    await session.dispose()
  }
}


/** GET /api/studio/scenarios/<encoded item id> returns ScenarioLibrary.
 * POST to the same URL accepts one action. No action sends a chat message. */
export type StudioScenarioAction =
  | { action: 'favorite'; favorite: boolean }
  | { action: 'save'; revision: string; input?: string; expected?: string; checks?: ScenarioCriterion[]; fromRunId?: string }
  | { action: 'draft'; exampleId: string; currentDraft: string }
  | { action: 'run'; revision: string; exampleId: string; mode: 'show' | 'check'; evidence:
      { conversationId: string; marker: string } | { observations: StudioCartState[] } }
