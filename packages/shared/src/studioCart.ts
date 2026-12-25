/** Structured evidence for the Studio add-to-cart action. Only goal can request an edit. */
export type StudioCartTarget = 'store' | 'preview' | 'edit'
export interface StudioCartContext {
  target?: StudioCartTarget
  productId?: string
}
export interface StudioCartSearch {
  tabId: string
  query: string
  /** Required with operationId. Obtained by planning in the same context. */
  selectionId?: string
  feedback?: {
    version: number
    /** Local scenario IDs for the same query in both environments. */
    labels: { store: string; preview: string }
  } | { version: number; rollback: true }
}

export interface StudioCartComparison {
  environment: 'store' | 'preview'
  expected: string
  before: string | null
  after: string | null
}

export interface StudioCartGap {
  gapId: string
  target: StudioCartTarget
  action: StudioCartStage['action']
  createdAt: number
}

export interface StudioCartSelection {
  status: 'selected' | 'catalog_gap'
  target: StudioCartTarget
  version: number
  correction: string | null
  comparison?: StudioCartComparison[]
  gapId?: string
  selectionId?: string
  action: StudioCartStage['action']
  components: Array<{ id: string; version: string; text: string | null }>
  contextBytes: number
}

export interface StudioCartRequest {
  search?: StudioCartSearch
  goal?: StudioCartContext
  task?: StudioCartContext
  dialogue?: StudioCartContext
  page?: 'store' | 'preview' | 'make'
  mode?: string
  selection?: { productId: string; surface?: 'store' | 'preview' }
  projectId?: string
  /** Without an operation ID the route only plans. Reuse it for retries. */
  operationId?: string
  /** Include first-task guidance and owner-only comparisons. */
  firstTask?: boolean
  /** Decide on a previous verified operation without executing it again. */
  remember?: boolean
}
export interface StudioCartStage {
  action: 'inspect' | 'editCode' | 'addOne' | 'verifyQuantity'
  surface: 'store' | 'preview' | 'project'
  itemIds: string[]
}
export type StudioCartDecision = {
  status: 'clarify'
  missing: 'target' | 'product' | 'project'
  question: string
  stages: []
} | {
  status: 'planned' | 'verified' | 'verificationFailed'
  target: StudioCartTarget
  productId: string
  projectId?: string
  search?: StudioCartSelection
  expectedDelta: 1
  stages: StudioCartStage[]
  before?: number
  after?: number | null
  releaseVersion?: number
}
export const STUDIO_CART_PATH = '/api/studio/stages/add-to-cart'

export interface StudioCartMetrics {
  count: number
  successRate: number | null
  avgClarifications: number | null
  avgDurationMs: number | null
  avgModelCostUsd: number | null
}

export interface StudioCartGuidance {
  source: string
  method: string[]
  execution: 'manual' | 'provider'
  preference?: { target: StudioCartTarget; expiresAt: number }
  offer?: { target: StudioCartTarget; expiresAt: number }
  quality?: { before: StudioCartMetrics; after: StudioCartMetrics }
}

export type StudioFirstCartResult = StudioCartDecision & { guidance: StudioCartGuidance }
