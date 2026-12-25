import { randomUUID } from 'node:crypto'
import type { StudioCartDecision, StudioCartGuidance, StudioCartMetrics, StudioCartRequest,
  StudioCartTarget, StudioFirstCartResult } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { builtinHash } from '../prompt/builtinItems.js'
import { userMemoryEnabled } from '../userMemory.js'
import { cartId, cartSteps } from './scenarios.js'

const category = 'studio.cart.target'
const lifetime = 30 * 86400000
const choices = {
  store: 'Suggest the external store for cart tasks. Ask before acting.',
  preview: 'Suggest an isolated preview for cart tasks. Ask before acting.',
  edit: 'Suggest a project change for cart tasks. Ask before acting.'
}

interface Sample {
  id: string
  started: number
  questions: string[]
  cohort?: string
  personalized?: boolean
  duration?: number
  success?: boolean
  offerUntil?: number
  decisionId?: string
  productHash?: string
  expiresAt?: number
}

function metrics(rows: Sample[]): StudioCartMetrics {
  const count = rows.length
  const average = (value: (row: Sample) => number) =>
    count ? rows.reduce((sum, row) => sum + value(row), 0) / count : null
  return { count, successRate: average(row => Number(row.success)),
    avgClarifications: average(row => row.questions.length),
    avgDurationMs: average(row => row.duration!),
    // The deterministic cart path never dispatches a model.
    avgModelCostUsd: count ? 0 : null }
}

export function cartRights(capabilities: readonly string[], version?: number) {
  return builtinHash(JSON.stringify([[...capabilities].sort(), version]))
}

function cohortKey(target: StudioCartTarget, input: StudioCartRequest, rights: string) {
  return builtinHash(JSON.stringify([target, input.projectId, input.mode ?? 'workspace', cartSteps, rights]))
}

export async function cartHistory(db: VoiceChatDb, user: string, tenant: string | undefined,
  target: StudioCartTarget, input: StudioCartRequest, rights: string) {
  const settings = userMemoryEnabled() && await db.settings.memorySettings(user)
  if (!settings || !settings.useMemory || settings.excludedCategories.includes(category)) return
  const key = 'studio.firstCart.' + builtinHash(JSON.stringify([user, tenant]))
  const rows: Sample[] = JSON.parse(await db.settings.getAppConfig(key) ?? '[]')
  const cohort = cohortKey(target, input, rights)
  const now = Date.now()
  const matching = rows.filter(r => r.cohort === cohort && r.expiresAt && r.expiresAt > now)
  const fact = matching.some(r => r.success) && (await db.memory.list(user, { category, scope: 'user' }))[0]
  const preference = fact && fact.text === choices[target] && fact.expiresAt && fact.expiresAt > now
    ? { target, expiresAt: fact.expiresAt } : undefined
  return { preference, attempts: matching.length, verified: matching.filter(r => r.success).length,
    lastUsedAt: matching.length ? Math.max(...matching.map(r => r.started)) : null,
    latencyMs: metrics(matching).avgDurationMs, costUsd: 0 }
}

export async function firstCart(db: VoiceChatDb, user: string, tenant: string | undefined,
  input: StudioCartRequest, result: StudioCartDecision, provider: boolean,
  started: number, rights: string): Promise<StudioFirstCartResult | null> {
  const guidance: StudioCartGuidance = {
    source: cartId,
    method: ['Check the selected product and its quantity.',
      'Add one unit without checking out.', 'Verify the quantity increased by one.'],
    execution: provider ? 'provider' : 'manual'
  }
  const response = { ...result, guidance }
  const deciding = input.remember !== undefined
  const settings = userMemoryEnabled() && await db.settings.memorySettings(user)
  if (!settings || !settings.useMemory || settings.excludedCategories.includes(category))
    return deciding ? null : response

  const now = Date.now()
  const plan = result.status === 'clarify' ? undefined : result
  const fact = (await db.memory.list(user, { category, scope: 'user' }))[0]
  const target = (Object.keys(choices) as StudioCartTarget[]).find(t => choices[t] === fact?.text)
  if (target && fact?.expiresAt && (plan ? plan.target === target : result.status === 'clarify' && result.missing === 'target'))
    guidance.preference = { target, expiresAt: fact.expiresAt }
  if (!settings.recordMemory) return deciding ? null : response

  const key = 'studio.firstCart.' + builtinHash(JSON.stringify([user, tenant]))
  const cohort = plan && cohortKey(plan.target, input, rights)
  const productHash = plan && builtinHash(JSON.stringify([user, tenant, input.operationId, plan.productId]))
  const id = input.operationId
  const retention = await db.settings.memoryRetention()
  const ttl = Math.min(lifetime, retention.maxRetentionMs ?? lifetime, settings.categoryRetentionMs[category] ?? lifetime)
  for (let retry = 0; retry < 5; retry++) {
    const raw = await db.settings.getAppConfig(key)
    const rows: Sample[] = raw ? JSON.parse(raw) : []
    let row = rows.find(r => r.id === id)
    if (deciding) {
      if (!plan || !row?.success || row.cohort !== cohort || row.productHash !== productHash ||
        row.decisionId || !row.offerUntil || row.offerUntil <= now)
        return null
      // Distinct claims prevent simultaneous accept and decline from writing identical CAS values.
      row.decisionId = randomUUID()
      if (!await db.settings.compareStudioConfig(key, raw, JSON.stringify(rows))) return null
      if (input.remember) {
        const saved = await db.memory.create(user, { scope: 'user', category, text: choices[plan.target],
          source: { kind: 'user_stated' }, expiresAt: row.offerUntil })
        if (!saved?.expiresAt) return null
        guidance.preference = { target: plan.target, expiresAt: saved.expiresAt }
      }
    } else if (id && result.status !== 'planned' && !row?.cohort) {
      if (!row) {
        row = { id, started, questions: [] }
        rows.unshift(row)
        rows.length = Math.min(rows.length, 100)
      }
      if (result.status === 'clarify') {
        if (!row.questions.includes(result.missing)) row.questions.push(result.missing)
      } else {
        row.cohort = cohort
        row.expiresAt = now + ttl
        row.productHash = productHash
        row.duration = Math.max(0, now - row.started)
        row.personalized = !!guidance.preference
        row.success = result.status === 'verified'
        if (row.success && !row.personalized) row.offerUntil = now + ttl
      }
      if (!await db.settings.compareStudioConfig(key, raw, JSON.stringify(rows))) continue
    }
    if (plan) {
      if (row?.cohort === cohort && row?.offerUntil && row.productHash === productHash && !row.decisionId && row.offerUntil > now)
        guidance.offer = { target: plan.target, expiresAt: row.offerUntil }
      const comparable = rows.filter(r => r.cohort === cohort)
      guidance.quality = { before: metrics(comparable.filter(r => !r.personalized)),
        after: metrics(comparable.filter(r => r.personalized)) }
    }
    return response
  }
  return response
}
