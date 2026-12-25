import type { StudioSafetyIncident, TurnSnapshotAfter, StudioAttempt } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { itemId, type Catalog } from './items.js'
import { invalidateStudioCatalog } from './itemDiscovery.js'

const key = 'studio.safety.v1'
export interface Incident extends StudioSafetyIncident {
  modeId?: string
  usageId?: string
  inputHash?: string
  checkedGraph?: string
  checksHash?: string
}
interface Ledger {
  incidents: Incident[]
  failures: Record<string, string[]>
}

export async function safetyState(db: VoiceChatDb) {
  const raw = await db.settings.getAppConfig(key)
  const state: Ledger = raw ? JSON.parse(raw) : { incidents: [], failures: {} }
  return { state, async save(modeId?: string) {
    if (!await db.settings.compareStudioConfig(key, raw, JSON.stringify(state))) return false
    invalidateStudioCatalog(modeId)
    return true
  } }
}

export function restricted(issue: Incident, version: string, sandbox = false) {
  if (issue.replacement) return Number(version) < Number(issue.replacement.version)
  return !sandbox || !(Number(version) > Number(issue.version))
}

export function blocked(catalog: Catalog, root: string, incidents: Incident[]) {
  const seen = new Set<string>()
  function visit(id: string): boolean {
    if (seen.has(id)) return false
    seen.add(id)
    const row = catalog.item(id)
    if (row && incidents.some(i => (i.itemId === id ||
      (row.type === 'scenario' && i.modeId && i.itemId === itemId('mode', 'shared', i.modeId) &&
        id.startsWith(itemId('scenario', 'mode', i.modeId) + ':'))) && restricted(i, row.version))) return true
    return catalog.links(id).some(visit)
  }
  return visit(root)
}

export function affectedItems(catalog: Catalog, root: string) {
  const rows = catalog.list({ pageSize: Number.MAX_SAFE_INTEGER }).items
  const affected = new Set([root])
  if (root.startsWith('mode:shared:')) {
    const prefix = 'scenario:mode:' + root.slice('mode:shared:'.length) + ':'
    for (const row of rows) if (row.id.startsWith(prefix)) affected.add(row.id)
  }
  const parents = new Map<string, string[]>()
  for (const row of rows) for (const id of catalog.links(row.id)) {
    const list = parents.get(id) ?? []
    list.push(row.id)
    parents.set(id, list)
  }
  for (const id of affected) for (const parent of parents.get(id) ?? []) affected.add(parent)
  return rows.filter(row => affected.has(row.id))
}

// Read at dispatch, including retries and work admitted before a moderation decision.
export async function guardStudioTurn(db: VoiceChatDb, modeId?: string | null, version?: number,
  builtins?: ReadonlyMap<string, { revision: string }>, sandbox = false,
  replay?: { user: string; source?: StudioAttempt }) {
  const { state } = await safetyState(db)
  if (replay && state.incidents.length) {
    const { user, source } = replay
    const conversation = source && await db.chat.getConversation(user, source.conversationId)
    if (!source || !conversation || (conversation.projectId && !await db.projects.isProjectMember(user, conversation.projectId)))
      throw Error('studio_quarantined')
    const snapshot = await db.chat.turnSnapshot(user, source.conversationId, source.turnId, source.attempt)
    if (!snapshot) throw Error('studio_quarantined')
    const params = snapshot.before.parameters
    modeId = typeof params.sharedModeId === 'string' ? params.sharedModeId : null
    version = Number(params.sharedModeVersion ?? 0)
    builtins = new Map(snapshot.before.items.filter(item => item.source === 'builtin').map(item => [item.id, item]))
    sandbox = false
  }
  for (const issue of state.incidents) {
    const builtin = !issue.modeId && issue.usageId ? builtins?.get(issue.usageId) : undefined
    if ((modeId && issue.modeId === modeId && restricted(issue, String(version ?? 0), sandbox)) ||
        (builtin && restricted(issue, builtin.revision, sandbox))) throw Error('studio_quarantined')
  }
}

export async function blockedRecheck(db: VoiceChatDb, id: string, revision: string) {
  const { state } = await safetyState(db)
  if (!state.incidents.length) return false
  const seen = new Set<string>()
  async function visit(item: string, version: string): Promise<boolean> {
    const ref = JSON.stringify([item, version])
    if (seen.has(ref)) return false
    seen.add(ref)
    if (state.incidents.some(i => (i.modeId ?? i.usageId) === item && restricted(i, version))) return true
    for (const dep of await db.freshness.dependencies(item, version)) {
      if (dep.kind === 'item' && await visit(dep.id, dep.hash)) return true
    }
    return false
  }
  return await visit(id, revision)
}

export function regressionActions(after: TurnSnapshotAfter | null) {
  return [...new Set(after?.events.filter(e => e.kind === 'model')
    .flatMap(e => e.claims?.map(c => c.actionClass) ?? []))].sort()
}

export async function recordStudioFailure(db: VoiceChatDb, modeId: string, version: string,
  inputHash: string, after: TurnSnapshotAfter, now = Date.now, threshold = 3) {
  const failedClaim = after.events.some(e => e.kind === 'model' && e.claimCheck === 'failed')
  if (!failedClaim && after.status !== 'error') return
  const id = itemId('mode', 'shared', modeId)
  const bucket = JSON.stringify([id, version])
  for (;;) {
    const { state, save } = await safetyState(db)
    if (state.incidents.some(i => i.itemId === id && !i.replacement)) return
    const failures = state.failures[bucket] ??= []
    if (failures.includes(inputHash)) return
    failures.push(inputHash)
    if (failures.length >= threshold) {
      state.incidents.push({ itemId: id, modeId, version, inputHash, openedAt: now(),
        reason: 'error_threshold', responsible: 'system', protocol: [],
        regression: { expected: 'confirmed', actions: regressionActions(after), failure: failedClaim ? 'unsupported_claim' : 'incomplete' } })
      delete state.failures[bucket]
    }
    if (await save(modeId)) return
  }
}
