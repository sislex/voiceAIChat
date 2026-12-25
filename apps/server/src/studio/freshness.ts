import {
  CLAUDE_MODELS, CODEX_MODELS, type SnapshotToolSchema, type StudioFreshnessDependency,
  type StudioFingerprint, type StudioFreshness, type StudioRecheckReport, type StudioVersionFreshness
} from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { sourceRevision } from '../llm/catalogSize.js'
import { loadBuiltins } from '../prompt/builtinItems.js'
import { blockedRecheck } from './safety.js'
import { registry } from '../prompt/builtinRegistry.js'

const DAY = 86_400_000
type Version = Awaited<ReturnType<VoiceChatDb['freshness']['versions']>>[number]
type Outcome = Pick<StudioRecheckReport, 'result' | 'costUsd'>
export interface RecheckOptions {
  memoryCheck?: RecheckOptions['execute']
  include?: (itemId: string) => boolean
  daily?: boolean
  dailyBudgetUsd?: number
  now?: () => number
  /** The executor must enforce the supplied hard limit before incurring costs. */
  execute?: (target: StudioFingerprint, maxCostUsd: number, archivedFact?: import('@voicechat/shared').MemoryFact) => Promise<Outcome | 'budget_exhausted'>
}

export function schemaDependencies(tools: SnapshotToolSchema[]): StudioFreshnessDependency[] {
  const groups = new Map<string, Set<string>>()
  for (const { name, inputSchema, outputSchema } of tools) {
    const hashes = groups.get(name) ?? new Set<string>()
    hashes.add(sourceRevision([inputSchema, outputSchema]))
    groups.set(name, hashes)
  }
  return Array.from(groups, ([id, hashes]) => ({ kind: 'tool_schema', id, hash: sourceRevision([...hashes].sort()) }))
}

export function modelHash(id: string) {
  const catalog = id.startsWith('claude:') ? CLAUDE_MODELS : CODEX_MODELS
  return sourceRevision([id, catalog.find(model => model.id === id.slice(id.indexOf(':') + 1)) ?? null])
}

export async function itemRevision(db: VoiceChatDb, id: string) {
  if (registry.has(id)) return (await loadBuiltins(db)).item(id).revision
  const mode = await db.settings.getSharedMode(id)
  return mode ? String(mode.version) : null
}

async function resolve(db: VoiceChatDb, { kind, id }: StudioFreshnessDependency) {
  switch (kind) {
    case 'model': return modelHash(id)
    case 'tool_schema': return await db.freshness.schemaHash(id) ?? null
    case 'item': return await itemRevision(db, id)
    case 'document': {
      const doc = await db.kb.kbDocumentById(id)
      return doc ? sourceRevision(doc.body) : null
    }
  }
}

const workers = new WeakMap<VoiceChatDb, Promise<void>>()

/** Serialize manual checks with the scheduled worker sharing its daily budget. */
export async function exclusiveRecheck<T>(db: VoiceChatDb, check: () => Promise<T>): Promise<T> {
  while (workers.has(db)) await workers.get(db)
  const result = check()
  const done = result.then(() => {}, () => {}).finally(() => workers.delete(db))
  workers.set(db, done)
  return await result
}

export function checkCost(cost: number, remaining: number) {
  if (!Number.isFinite(cost) || cost < 0 || cost > remaining) throw Error('Invalid recheck cost')
}

export class StudioFreshnessService {
  constructor(private readonly db: VoiceChatDb, private readonly options: RecheckOptions = {}) {}

  private now() { return (this.options.now ?? Date.now)() }

  async confirm(target: StudioFingerprint, costUsd: number) {
    const { itemId, revision } = target
    const existing = (await this.db.freshness.versions(itemId)).find(row => row.revision === revision)
    await this.db.freshness.record(target, {
      itemId, revision, costUsd, checkedAt: this.now(), trigger: 'lab', result: 'passed'
    }, existing?.last_change ?? null)
  }

  private async compare(row: Version) {
    const dependencies = await this.db.freshness.dependencies(row.item_id, row.revision)
    const changed: StudioVersionFreshness['changed'] = []
    const current: StudioFreshnessDependency[] = []
    for (const dep of dependencies) {
      const currentHash = await resolve(this.db, dep)
      if (currentHash !== dep.hash) changed.push({ ...dep, currentHash })
      if (currentHash !== null) current.push({ ...dep, hash: currentHash })
    }
    return { current, changed }
  }

  /** Read-only assessment for trust reports. Never schedule work from a catalog read. */
  async trustBaseline(itemId: string, revision: string) {
    const row = (await this.db.freshness.versions(itemId)).find(v => v.revision === revision)
    if (!row) return
    if (row.failed) return { reason: 'failed_recheck' as const }
    if (row.pending === 'change' || (await this.compare(row)).changed.length) {
      return { reason: 'dependency_changed' as const }
    }
    if (row.last_change) return { since: Number(row.verified_at) }
  }

  private async inspect(row: Version): Promise<StudioVersionFreshness> {
    const { changed } = await this.compare(row)
    if (changed.length && !row.pending && !row.failed) {
      await this.db.freshness.enqueue(row.item_id, row.revision, 'change')
      row.pending = 'change'
    }
    const state = row.failed || await blockedRecheck(this.db, row.item_id, row.revision) ? 'failed' : changed.length || row.pending === 'change' ? 'needs_recheck' : 'fresh'
    return {
      revision: row.revision, state, changed, recommended: state === 'fresh',
      ...(row.pending ? { pending: { trigger: row.pending, ...(row.reason && { reason: row.reason }) } } : {})
    }
  }

  async status(itemId: string, revision?: string): Promise<StudioFreshness> {
    const versions = []
    for (const row of await this.db.freshness.versions(itemId)) versions.push(await this.inspect(row))
    const selected = revision ?? await itemRevision(this.db, itemId) ?? versions[0]?.revision ?? null
    const version = versions.find(v => v.revision === selected)
    return { itemId, versions, ...(version ?? { revision: selected, state: 'unknown', changed: [], recommended: false }) }
  }

  run() {
    const running = workers.get(this.db)
    if (running) return running
    const work = this.drain().finally(() => workers.delete(this.db))
    workers.set(this.db, work)
    return work
  }

  private async drain() {
    const repo = this.db.freshness
    const now = this.now()
    const { execute, daily, dailyBudgetUsd = 0 } = this.options
    for (const row of await repo.versions()) {
      if (this.options.include && !this.options.include(row.item_id)) continue
      if (!row.pending) await this.inspect(row)
      if (daily && !row.pending && row.verified_at <= now - DAY) {
        await repo.enqueue(row.item_id, row.revision, 'schedule')
      }
    }
    if (!execute) return
    let remaining = dailyBudgetUsd - await repo.spent(Math.floor(now / DAY) * DAY)
    for (const row of (await repo.versions()).reverse()) {
      if (!row.pending || (this.options.include && !this.options.include(row.item_id))) continue
      if (await blockedRecheck(this.db, row.item_id, row.revision)) continue
      if (!Number.isFinite(remaining) || remaining <= 0) return await repo.exhausted()
      const { current, changed } = await this.compare(row)
      const target = { itemId: row.item_id, revision: row.revision, dependencies: current }
      // A missing source cannot be silently dropped from a successful baseline.
      const outcome = changed.some(dep => dep.currentHash === null)
        ? { result: 'failed' as const, costUsd: 0 }
        : await execute(target, remaining)
      if (outcome === 'budget_exhausted') return await repo.exhausted()
      checkCost(outcome.costUsd, remaining)
      remaining -= outcome.costUsd
      await repo.record(target, {
        itemId: row.item_id, revision: row.revision, trigger: row.pending, checkedAt: this.now(), ...outcome
      }, row.last_change)
    }
  }
}
