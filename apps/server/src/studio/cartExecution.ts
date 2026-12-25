import type { StudioCartDecision, StudioAutonomyGoal, StudioAction } from '@voicechat/shared'
import { clarify } from './cartPlan.js'

type Plan = Exclude<StudioCartDecision, { status: 'clarify' }>
interface Scope { userId: string; tenantId?: string; operationId: string }
interface Cart {
  quantity(productId: string): Promise<number | null>
  addOne(productId: string): Promise<void>
}

export interface DemoProjects { tenant: string; ids: readonly string[] }

/** Providers authorize the surface before lookup and deduplicate by account + operation ID,
 * including concurrent retries. Null means the surface is inaccessible. */
export interface CartProvider {
  demoProjects?: DemoProjects
  /** Restrict persisted goals to public catalog identifiers. Execute must enforce
   * the exact quoted terms and deduplicate by account and step key. */
  commerce?: {
    accepts(goal: StudioAutonomyGoal): boolean
    execute(scope: Scope, goal: StudioAutonomyGoal, step: StudioAction): Promise<boolean>
    verified(scope: Scope): Promise<boolean>
  }
  once(scope: Scope, plan: Plan, run: () => Promise<StudioCartDecision | null>): Promise<StudioCartDecision | null>
  store(scope: Scope): Promise<Cart | null>
  sandbox(scope: Scope, projectId?: string): Promise<Cart | null>
  project(scope: Scope, projectId: string): Promise<{
    hasProduct(productId: string): Promise<boolean>
    editAndOpenSandbox(productId: string): Promise<Cart>
  } | null>
}

export async function executeCart(provider: CartProvider, scope: Scope, plan: Plan) {
  return provider.once(scope, plan, async () => {
    const { productId, target, projectId } = plan
    let cart: Cart | null
    if (target === 'edit') {
      if (!projectId) return clarify('project')
      const project = await provider.project(scope, projectId)
      if (!project) return null
      if (!await project.hasProduct(productId)) return clarify('product')
      cart = await project.editAndOpenSandbox(productId)
    } else {
      cart = target === 'store' ? await provider.store(scope) : await provider.sandbox(scope, projectId)
    }
    if (!cart) return null
    // Unknown products must never be treated as an empty line.
    const before = await cart.quantity(productId)
    if (before === null || !Number.isSafeInteger(before) || before < 0 || before === Number.MAX_SAFE_INTEGER) return clarify('product')
    await cart.addOne(productId)
    const after = await cart.quantity(productId)
    return { ...plan, before, after, status: after === before + 1 ? 'verified' : 'verificationFailed' }
  })
}
