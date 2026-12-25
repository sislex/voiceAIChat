import type { StudioItem, StudioLibraryRef, StudioLibraryIssue, StudioLibraryLink, StudioStorageJob } from '@voicechat/shared'
import type { Catalog } from './items.js'
import { sourceOf } from './itemVersions.js'

export interface LibraryState {
  merges: { source: StudioLibraryRef; target: StudioLibraryRef }[]
  links: StudioLibraryLink[]
  flags: { id: string; pinned: boolean; critical: boolean }[]
  archived: StudioLibraryRef[]
  jobs: StudioStorageJob[]
}

export function libraryState(raw: string | null): LibraryState {
  return raw ? JSON.parse(raw) : { merges: [], links: [], flags: [], archived: [], jobs: [] }
}

export function contract(c: Catalog, row: StudioItem) {
  const { set, child } = sourceOf(c, row.id)
  const rule = set?.instructions.find(x => x.id === child)
  const skill = set?.skills.find(x => x.id === child)
  const scenario = set?.scenarios.find(x => x.id === child)
  return JSON.stringify([row.type, row.stageTemplate, row.tool?.inputSchema, row.tool?.effect,
    rule?.condition, rule?.required, skill?.tools, scenario?.inputs, scenario?.tools])
}

export function compatible(c: Catalog, a: StudioItem, b: StudioItem) {
  if (a.id === b.id || !['skill', 'instruction', 'scenario'].includes(a.type)) return false
  const rights = (row: StudioItem) => JSON.stringify([row.source, row.scope, row.owner, row.projectIds,
    row.editable, row.inherited, row.immutable, sourceOf(c, row.id).mode?.grants])
  return a.editable && rights(a) === rights(b) && contract(c, a) === contract(c, b)
    && c.body(a.id)?.text === c.body(b.id)?.text && a.description === b.description
}

export function applyLibrary(c: Catalog, state: LibraryState) {
  for (const { from, target } of state.links) {
    if (c.item(from) && c.item(target.id)) c.uses(from, target.id)
  }
  for (const { source, target } of state.merges) {
    const a = c.item(source.id), b = c.item(target.id)
    if (a?.version === source.version && b?.version === target.version && compatible(c, a, b)) c.hide(a.id, b.id)
  }
  for (const ref of state.archived) if (c.item(ref.id)?.version === ref.version) c.hide(ref.id)
}

export function inspectGraph(c: Catalog, links: StudioLibraryLink[], remove?: string) {
  const issues: StudioLibraryIssue[] = []
  const edges = new Map<string, Set<string>>()
  for (const { id } of c.all()) {
    // Built-in text is intentionally absent from a non-admin projection.
    edges.set(id, new Set(c.links(id).filter(to => c.item(to) || !to.startsWith('builtinText:'))))
  }
  for (const { from, target, type } of links) {
    if (!edges.has(from)) continue
    const row = c.item(target.id)
    edges.get(from)!.add(target.id)
    if (row && (row.version !== target.version || row.type !== type)) {
      const issue: StudioLibraryIssue = { kind: 'incompatible', from, to: target.id, replacements: [] }
      if (row.type !== type) issue.reason = 'type_mismatch'
      else if (row.id === from) issue.reason = 'self_reference'
      else if (row.id === remove) issue.reason = 'pending_removal'
      else issue.replacements = [{ id: row.id, version: row.version }]
      issues.push(issue)
    }
  }
  const visiting = new Set<string>(), done = new Set<string>()
  function visit(from: string) {
    visiting.add(from)
    for (const to of edges.get(from)!) {
      if (!edges.has(to)) issues.push({ kind: 'missing', from, to })
      else if (to === remove) {
        const membership = c.item(from)?.type === 'mode' && c.item(to)?.type === 'skill'
        if (!membership || links.some(l => l.from === from && l.target.id === to)) issues.push({ kind: 'in_use', from, to })
      }
      else if (visiting.has(to)) issues.push({ kind: 'cycle', from, to })
      else if (!done.has(to)) visit(to)
    }
    visiting.delete(from)
    done.add(from)
  }
  for (const id of edges.keys()) if (!done.has(id)) visit(id)
  for (const issue of issues) {
    if (issue.kind === 'cycle') continue
    const old = c.item(issue.to)
    const type = links.find(l => l.from === issue.from && l.target.id === issue.to)?.type ?? issue.to.split(':')[0]
    issue.replacements ??= []
    const expected = old && contract(c, old)
    for (const row of c.all()) {
      if (row.type !== type || row.id === issue.to || row.id === issue.from || row.id === remove) continue
      if (old && expected !== contract(c, row)) continue
      if (!old && row.id.split(':').slice(0, -1).join(':') !== issue.to.split(':').slice(0, -1).join(':')) continue
      issue.replacements.push({ id: row.id, version: row.version })
      if (issue.replacements.length === 5) break
    }
  }
  return issues
}

const day = 86400000
export function archiveReview(c: Catalog, state: LibraryState, active: Set<string>, usage: Map<string, number>, now: number) {
  const incoming = new Map<string, string[]>()
  function add(from: string, to: string) {
    const refs = incoming.get(to) ?? []
    refs.push(from)
    incoming.set(to, refs)
  }
  for (const row of c.all()) {
    for (const to of c.links(row.id)) {
      // A mode contains its own skills even when no chat or scenario uses them.
      if (row.type === 'mode' && c.item(to)?.type === 'skill' && !active.has(sourceOf(c, row.id).mode?.id ?? '')) continue
      add(row.id, to)
    }
  }
  for (const link of state.links) if (c.item(link.from)) add(link.from, link.target.id)
  const flags = new Map(state.flags.map(f => [f.id, f]))
  const merged = new Set(state.merges.flatMap(m => [m.source.id, m.target.id]))
  const archived = new Map(state.archived.map(ref => [ref.id, ref.version]))
  const rows = []
  for (const row of c.all()) {
    if (!row.editable || row.scope !== 'personal' || row.type !== 'skill') continue
    const { id, version } = row
    const { critical = false, pinned = false } = flags.get(id) ?? {}
    const dependencies = incoming.get(id) ?? []
    const last = Math.max(row.updatedAt ?? row.createdAt ?? now, usage.get(c.body(id)?.usageId ?? '') ?? 0)
    const idleDays = Math.floor((now - last) / day)
    const hidden = archived.get(id) === version
    const eligible = !hidden && !merged.has(id) && !critical && !pinned && !dependencies.length && idleDays >= 30
    rows.push({ id, version, critical, pinned, idleDays, dependencies, archived: hidden, eligible })
  }
  return rows
}

export function measure(c: Catalog, state: LibraryState, scope: string, cursor: string | null, quota: number) {
  let job = state.jobs.find(j => j.scope === scope)
  if (!job) {
    job = { scope, cursor: null, bytes: 0, chargedUnits: 0, quota, done: false }
    state.jobs.push(job)
  }
  if (job.cursor !== cursor || job.done) return job
  const rows = [...c.all()].filter(r => r.scope === scope && (!cursor || r.id > cursor))
    .sort((a, b) => a.id < b.id ? -1 : 1)
  job.quota = quota
  for (const row of rows.slice(0, quota)) {
    job.bytes += Buffer.byteLength(JSON.stringify([row, c.body(row.id)]))
    job.chargedUnits++
    job.cursor = row.id
  }
  job.done = rows.length <= quota
  return job
}
