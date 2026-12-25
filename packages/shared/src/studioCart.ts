/** Structured evidence for the Studio add-to-cart action. Only goal can request an edit. */
export type StudioCartTarget = 'store' | 'preview' | 'edit'
export interface StudioCartContext {
  target?: StudioCartTarget
  productId?: string
}
export interface StudioCartRequest {
  goal?: StudioCartContext
  task?: StudioCartContext
  dialogue?: StudioCartContext
  page?: 'store' | 'preview' | 'make'
  mode?: string
  selection?: { productId: string; surface?: 'store' | 'preview' }
  projectId?: string
  /** Without an operation ID the route only plans. Reuse it for retries. */
  operationId?: string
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
  expectedDelta: 1
  stages: StudioCartStage[]
  before?: number
  after?: number | null
  releaseVersion?: number
}
export const STUDIO_CART_PATH = '/api/studio/stages/add-to-cart'
