import type { Sql } from '@sislexa/identity/storage-sql/types'
import type { LabRunResult, TurnSnapshotBefore, StudioItemRun } from '@voicechat/shared'

type Proof = {
  mode: string | null
  version: string | null
  order: string
  items: Array<[string, string, string]>
}

function proof(before: TurnSnapshotBefore): Proof {
  const p = before.parameters
  const sent = new Set(before.blocks.flatMap(block => block.itemIds))
  return {
    mode: typeof p.sharedModeId === 'string' ? p.sharedModeId : null,
    version: typeof p.sharedModeVersion === 'number' ? String(p.sharedModeVersion) : null,
    order: before.orderRevision,
    // The attachment list also contains unselected skills and scenarios.
    items: before.items.filter(i => i.source === 'builtin' || sent.has(i.id))
      .map(i => [i.id, i.revision, i.hash])
  }
}

type Saved = LabRunResult & { studioProof?: Proof & { tenant: string | null } }

// Keep only revision evidence when a laboratory conversation is discarded.
export async function labEvidence(sql: Sql, run: string, result: LabRunResult): Promise<Saved> {
  const row = await sql.get<{ before_json: string; tenant_id: string | null }>(
    `SELECT s.before_json, c.tenant_id FROM lab_runs r JOIN lab_experiments e ON e.id = r.experiment_id
      JOIN conversations c ON c.id = r.conversation_id AND c.user_id = e.user_id
      JOIN turn_snapshots s ON s.conversation_id = c.id
      WHERE r.id = ? AND s.expires_at > ? AND s.after_json IS NOT NULL
      ORDER BY s.created_at DESC, s.attempt DESC LIMIT 1`, [run, Date.now()])
  if (!row) return result
  const { before } = JSON.parse(row.before_json)
  return { ...result, studioProof: { ...proof(before), tenant: row.tenant_id } }
}

export interface EvidenceQuery {
  user: string
  tenant?: string
  from: number
  to: number
  key?: string
  mode?: string
  group: string
  revision?: string
  hash?: string
}

export function participated(p: Proof, q: EvidenceQuery) {
  if (q.mode && p.mode !== q.mode) return false
  if (q.mode && q.group === 'shared') return !!q.mode && (!q.revision || p.version === q.revision)
  if (q.mode && q.group === 'order') return !!q.mode && (!q.revision || p.order === q.revision)
  const item = p.items.find(([id]) => id === q.key)
  if (!item) return false
  if (!q.revision) return true
  if (q.mode) return p.version === q.revision && (!q.hash || item[2] === q.hash)
  return item[1] === q.revision && (!q.hash || item[2] === q.hash)
}

export type ItemRun = StudioItemRun

function metrics(m: Partial<LabRunResult>) {
  return { costUsd: m.costUsd ?? null, durationMs: m.durationMs ?? null,
    inputTokens: m.inputTokens ?? null, outputTokens: m.outputTokens ?? null }
}

export async function itemEvidence(sql: Sql, q: EvidenceQuery): Promise<ItemRun[]> {
  const out: ItemRun[] = []
  const now = Date.now()
  // Bound memory even for large snapshots. Never return the stored prompts or answers.
  const path = (field: string, key: string) => sql.engine === 'postgres'
    ? '(' + field + "::jsonb -> '" + key + "')::text"
    : "json_extract(" + field + ", '$." + key + "')"
  const labs = await sql.all<{ id: string; experiment_id: string; started_at: number; status: string;
    result_json: string; conversation_id: string | null }>(
    `SELECT r.id, r.experiment_id, r.started_at, r.status, r.result_json, r.conversation_id
      FROM lab_runs r JOIN lab_experiments e ON e.id = r.experiment_id
      WHERE e.user_id = ? AND r.started_at >= ? AND r.started_at < ?
      AND r.status IN ('passed','failed','error','cancelled')`, [q.user, q.from, q.to])
  const linked = new Map<string, (typeof labs)[number]>()
  function lab(row: typeof labs[number], result: Saved) {
    out.push({ source: 'lab', experimentId: row.experiment_id, runId: row.id,
      at: Number(row.started_at), model: result.model ?? null, status: row.status, stages: ['model'], ...metrics(result) })
  }
  for (const row of labs) {
    const result = JSON.parse(row.result_json || '{}') as Saved
    const saved = result.studioProof
    if (saved) {
      if ((!saved.tenant || saved.tenant === q.tenant) && participated(saved, q)) lab(row, result)
    } else if (row.conversation_id) linked.set(row.conversation_id, row)
  }
  for (let offset = 0; ; offset += 64) {
    const rows = await sql.all<{ conversation_id: string; turn_id: string; attempt: number; created_at: number;
      before_data: string; metrics: string; status: string; model: string | null; lab_id: string | null }>(
      `SELECT s.conversation_id, s.turn_id, s.attempt, s.created_at, r.id AS lab_id,
        ${path('s.before_json','before')} AS before_data, ${path('s.after_json','metrics')} AS metrics,
        ${path('s.after_json','status')} AS status, ${path('s.after_json','resolvedModel')} AS model
        FROM turn_snapshots s JOIN conversations c ON c.id = s.conversation_id
        LEFT JOIN lab_runs r ON r.conversation_id = c.id
        WHERE c.user_id = ? AND (c.tenant_id IS NULL OR c.tenant_id = ?)
        AND s.created_at >= ? AND s.created_at < ? AND s.expires_at > ? AND s.after_json IS NOT NULL
        ORDER BY s.created_at DESC, s.conversation_id, s.turn_id, s.attempt DESC LIMIT 64 OFFSET ?`,
      [q.user, q.tenant ?? '', q.from, q.to, now, offset])
    for (const row of rows) {
      const before = JSON.parse(row.before_data) as TurnSnapshotBefore
      if (row.lab_id) {
        const run = linked.get(row.conversation_id)
        linked.delete(row.conversation_id)
        if (run && participated(proof(before), q)) lab(run, JSON.parse(run.result_json || '{}'))
        continue
      }
      if (!participated(proof(before), q)) continue
      const scalar = (v: string | null) => v && sql.engine === 'postgres' ? JSON.parse(v) as string | null : v
      out.push({ source: 'turn', conversationId: row.conversation_id, turnId: row.turn_id,
        attempt: Number(row.attempt), at: Number(row.created_at), model: scalar(row.model) ?? before.model,
        status: scalar(row.status) ?? 'unknown', stages: ['model'], ...metrics(JSON.parse(row.metrics || '{}')) })
    }
    if (rows.length < 64) break
  }
  return out.sort((a, b) => b.at - a.at || JSON.stringify(a).localeCompare(JSON.stringify(b)))
}
