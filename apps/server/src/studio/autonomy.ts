import { createHash, randomUUID } from 'node:crypto'
import type { StudioAction, StudioAutonomyCommand, StudioAutonomyState as State, StudioDecision,
  StudioAutonomyGoal, StudioTerms } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import type { CartProvider } from './cartExecution.js'
import { cartId } from './scenarios.js'

export interface Actor { userId: string; tenantId?: string }

export async function autonomyState(db: VoiceChatDb, actor: Actor, projectId?: string) {
  const identity = projectId ? ['project', projectId] : ['user', actor.userId, actor.tenantId]
  const key = 'studio.autonomy.v1.' + createHash('sha256').update(JSON.stringify(identity)).digest('hex')
  const raw = await db.settings.getAppConfig(key)
  const state: State = raw ? JSON.parse(raw).state : {
    policy: { level: projectId ? 4 : 2 }, revision: 0, operations: []
  }
  // compareStudioConfig verifies by reading back. Distinguish identical concurrent claims.
  return { state, save: () => db.settings.compareStudioConfig(key, raw,
    JSON.stringify({ state, nonce: randomUUID() })) }
}

async function restrictions(db: VoiceChatDb, actor: Actor, state: State, projectId?: string) {
  const project = projectId && (await autonomyState(db, actor, projectId)).state
  const policies = [state.policy]
  if (project) policies.push(project.policy)
  return {
    version: [cartId, state.revision, project ? project.revision : 0].join(':'),
    check(step: StudioAction, goal?: StudioAutonomyGoal, spent = 0) {
      const now = Date.now()
      const cost = step === 'pay' || step === 'order' ? goal?.amountCents ?? 0 : 0
      const required = goal?.trigger === 'event' || goal?.trigger === 'schedule' ? 4
        : goal?.trigger === 'chain' || cost ? 3 : step === 'add' ? 2 : step === 'compare' ? 1 : 0
      if (goal && goal.expiresAt <= now) return 'expired'
      if (goal && spent + cost > goal.budgetCents) return 'budget'
      if (goal && step === 'add' && !goal.requestedAdd) return 'request_required'
      for (const policy of policies) {
        if (policy.deny?.includes(step)) return 'forbidden'
        if (Math.min(policy.level, policy.scenarioLevel ?? 4) < required) return 'level'
        if (policy.expiresAt !== undefined && policy.expiresAt <= now) return 'expired'
        if (policy.budgetCents !== undefined && spent + cost > policy.budgetCents) return 'budget'
      }
    }
  }
}

export async function cartRestriction(db: VoiceChatDb, actor: Actor, projectId?: string) {
  const { state } = await autonomyState(db, actor)
  return (await restrictions(db, actor, state, projectId)).check('add')
}

function sameTerms(a: StudioTerms, b: StudioTerms) {
  return a.store === b.store && a.productId === b.productId &&
    a.quantity === b.quantity && a.amountCents === b.amountCents
}

export async function autonomyCommand(db: VoiceChatDb, actor: Actor, cmd: StudioAutonomyCommand,
  commerce: CartProvider['commerce'], textOnly: boolean) {
  const { operationId } = cmd
  const { state, save } = await autonomyState(db, actor)
  let operation = state.operations.find(row => row.operationId === operationId)
  if (cmd.action === 'start') {
    if (operation) return { error: 'operation_exists' }
    if (!commerce?.accepts(cmd.goal)) return { error: 'unsupported_goal' }
    operation = { operationId, goal: cmd.goal, completed: [], spentCents: 0, stopped: false, decisions: [] }
    state.operations.push(operation)
    return await save() ? operation : { error: 'conflict' }
  }
  if (!operation) return { error: 'missing_operation' }
  const { goal } = operation
  const policy = await restrictions(db, actor, state, goal.projectId)
  const index = operation.completed.length
  const step = goal.steps[index]
  const confirmed = operation.confirmation === policy.version ||
    (!!operation.pending && (step === 'order' || step === 'pay'))
  const record = (outcome: StudioDecision['outcome'], reason: string): StudioDecision => ({
    at: Date.now(), index, actor: actor.userId, policyVersion: policy.version, confirmed, outcome, reason
  })
  const row = operation
  async function finish(outcome: StudioDecision['outcome'], reason: string) {
    row.decisions.push(record(outcome, reason))
    return await save() ? row : { error: 'conflict' }
  }
  if (cmd.action === 'stop') {
    operation.stopped = true
    delete operation.confirmation
    return finish('cancelled', 'user_stop')
  }
  if (cmd.index !== index || cmd.step !== step || !sameTerms(goal, cmd.terms)) {
    delete operation.confirmation
    return finish('denied', 'goal_mismatch')
  }
  const sensitive = step === 'order' || step === 'pay'
  const pending = operation.pending
  if (pending && cmd.action !== 'step') return finish('denied', 'pending')
  if (!pending) {
    if (operation.stopped) return finish('cancelled', 'user_stop')
    const denial = policy.check(step, goal, operation.spentCents)
    if (denial) return finish('denied', denial)
    if (cmd.action === 'confirm') {
      if (!sensitive) return finish('denied', 'unexpected_confirmation')
      operation.confirmation = policy.version
      return finish('confirmed', step)
    }
    if (sensitive && !confirmed) return finish('denied', 'confirmation_required')
    if (textOnly || !commerce) return finish('denied', 'unavailable')
    operation.pending = operationId + ':' + index
    delete operation.confirmation
  }
  const scope = { ...actor, operationId: operation.pending! }
  operation.decisions.push(pending ? record('reconciling', step) : record('allowed', goal.trigger))
  if (!await save()) return { error: 'conflict' }

  // Never replay an outstanding write. Only a positive receipt advances the cursor.
  let verified = false
  try {
    verified = !!(pending ? await commerce?.verified(scope) : await commerce?.execute(scope, goal, step))
  } catch {
    // Executor errors can contain credentials. Persist only the outcome.
  }
  // Stop or policy updates can race with the external call. Merge the receipt
  // into the latest state without losing cancellation or completed changes.
  for (let attempt = 0; attempt < 5; attempt++) {
    const latest = await autonomyState(db, actor)
    const row = latest.state.operations.find(item => item.operationId === operationId)!
    if (row.pending !== scope.operationId) return row
    if (verified) {
      row.completed.push(step)
      if (step === 'pay') row.spentCents += goal.amountCents
      delete row.pending
    }
    row.decisions.push(verified ? record('completed', step) : record('unknown', 'receipt_unavailable'))
    if (await latest.save()) return row
  }
  return { error: 'conflict' }
}
