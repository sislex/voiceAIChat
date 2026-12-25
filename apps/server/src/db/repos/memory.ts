import type { GrantMemoryConsent, MemoryConsent, CreateMemoryFact, CorrectMemoryFact, ForgetMemoryResult, MemoryFact, MemoryFactHistory } from '@voicechat/shared'
import { BaseRepo, type RepoContext } from './base.js'
import { MemoryJournal } from '../memoryJournal.js'

interface Context {
  userId: string
  turnId?: string
  projectId?: string | null
  conversationId?: string | null
  taskId?: string | null
}

interface Row {
  id: string
  revision: number
  owner_id: string
  scope: MemoryFact['scope']
  project_id: string | null
  conversation_id: string | null
  task_id: string | null
  category: string
  fact_text: string
  source_json: string
  derived_from_id: string | null
  disposition: 'archived' | 'revoked' | null
  parent_revision: number | null
  archive_token: string | null
  created_at: number
  updated_at: number
  expires_at: number | null
  last_used_at: number | null
  status: MemoryFact['status']
}

function fact(r: Row): MemoryFact {
  return {
    id: r.id, revision: r.revision, ownerId: r.owner_id, scope: r.scope, category: r.category,
    text: r.fact_text, source: JSON.parse(r.source_json), status: r.disposition ?? r.status,
    createdAt: r.created_at, updatedAt: r.updated_at,
    projectId: r.project_id ?? undefined, conversationId: r.conversation_id ?? undefined,
    taskId: r.task_id ?? undefined, derivedFromId: r.derived_from_id ?? undefined,
    expiresAt: r.expires_at ?? undefined, lastUsedAt: r.last_used_at ?? undefined
  }
}

// Apply the live ACL in the statement that reads content, including owner management requests.
const accessible = `
  (f.project_id IS NULL OR EXISTS (SELECT 1 FROM project_members pm
    WHERE pm.project_id = f.project_id AND pm.username = ?))
  AND (f.conversation_id IS NULL OR EXISTS (SELECT 1 FROM conversations c
    WHERE c.id = f.conversation_id AND c.user_id = f.owner_id
      AND (c.project_id = f.project_id OR (c.project_id IS NULL AND f.project_id IS NULL))))
  AND (f.task_id IS NULL OR EXISTS (SELECT 1 FROM tasks t
    WHERE t.id = f.task_id AND t.project_id = f.project_id))`

export class MemoryRepo extends BaseRepo {
  constructor(ctx: RepoContext, private readonly journal = new MemoryJournal()) { super(ctx) }

  async reapplyDeletions(): Promise<void> {
    const key = 'memory.deletionJournal'
    const expected = await this.repos.settings.getAppConfig(key)
    const journal = await this.journal.entries(expected)
    if (!journal) return
    if (!expected) await this.repos.settings.setAppConfig(key, journal.key)
    for (const { owner, id } of journal.deletions) {
      await this.sql.transaction(async () => { await this.eraseTree(owner, id) })
    }
  }

  // Materialize the earliest deadline for all revisions. A relaxed policy cannot revive data.
  // Archived facts are included so that a later return to use cannot outlive the policy.
  async tightenRetention(ms: number, owner?: { userId: string; category: string }): Promise<void> {
    // Carry the parent's deadline across categories and project publications in one statement.
    await this.sql.run(`WITH RECURSIVE deadlines(owner_id, id, deadline) AS (
      SELECT owner_id, id, created_at + ? FROM user_memory_facts
      WHERE (status = 'active' OR disposition = 'archived') ${owner ? 'AND owner_id = ? AND category = ?' : ''}
      UNION
      SELECT f.owner_id, f.id, d.deadline FROM user_memory_facts f
      JOIN deadlines d ON d.id = f.derived_from_id AND d.owner_id = f.owner_id
      WHERE f.status = 'active' OR f.disposition = 'archived'
    ), earliest AS (
      SELECT owner_id, id, MIN(deadline) AS deadline FROM deadlines GROUP BY owner_id, id
    )
    UPDATE user_memory_facts AS f SET expires_at = e.deadline FROM earliest e
    WHERE f.owner_id = e.owner_id AND f.id = e.id
      AND (f.expires_at IS NULL OR f.expires_at > e.deadline)`,
      [ms, ...(owner ? [owner.userId, owner.category] : [])])
  }

  private async readFilter(userId: string) {
    const { useMemory, excludedCategories } = await this.repos.settings.memorySettings(userId)
    if (!useMemory) return null
    const clause = excludedCategories.length ? ' AND f.category NOT IN (' + excludedCategories.map(() => '?').join(',') + ')' : ''
    return { clause, excludedCategories }
  }

  async grant(userId: string, input: GrantMemoryConsent): Promise<MemoryConsent | null> {
    if (!await this.repos.projects.isProjectMember(userId, input.recipientProjectId)) return null
    const source = await this.get(userId, input.factId)
    if (!source || source.scope !== 'user' || source.revision !== input.revision ||
      input.expiresAt <= this.now()) return null
    const id = this.newId()
    await this.sql.run(`INSERT INTO user_memory_consents
      (id, owner_id, fact_id, revision, recipient_project_id, fields_json, expires_at, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'pending')`,
      [id, userId, input.factId, input.revision, input.recipientProjectId, JSON.stringify(input.fields), input.expiresAt])
    return { ...input, id, status: 'pending' }
  }

  async consents(userId: string, id?: string): Promise<MemoryConsent[]> {
    const rows = await this.sql.all<{
      id: string; fact_id: string; revision: number; recipient_project_id: string; fields_json: string
      expires_at: number; revoked_at: number | null; published_fact_id: string | null; status: MemoryConsent['status']
    }>(`SELECT * FROM user_memory_consents WHERE owner_id = ? ${id === undefined ? '' : 'AND id = ?'}`,
      id === undefined ? [userId] : [userId, id])
    return rows.map(row => ({
      id: row.id, factId: row.fact_id, revision: row.revision, recipientProjectId: row.recipient_project_id,
      fields: JSON.parse(row.fields_json), expiresAt: row.expires_at, revokedAt: row.revoked_at ?? undefined,
      publishedFactId: row.published_fact_id ?? undefined, status: row.status
    }))
  }

  async consent(userId: string, id: string): Promise<MemoryConsent | null> {
    return (await this.consents(userId, id))[0] ?? null
  }

  async revoke(userId: string, id: string): Promise<MemoryConsent | null> {
    return await this.sql.transaction(async () => {
      await this.sql.run(`UPDATE user_memory_consents SET revoked_at = COALESCE(revoked_at, ?),
        status = CASE WHEN published_fact_id IS NULL THEN 'cancelled' ELSE 'review_required' END
        WHERE id = ? AND owner_id = ?`, [this.now(), id, userId])
      const consent = await this.consent(userId, id)
      const published = consent?.publishedFactId
      if (published) {
        for (const target of [published, ...await this.descendants(userId, published)]) {
          await this.sql.run(`UPDATE user_memory_facts SET status = 'superseded', updated_at = ?
            WHERE id = ? AND owner_id = ? AND status = 'active'`, [this.now(), target, userId])
        }
      }
      return consent
    })
  }

  // The pending consent is the queue item. Claim and publish in the same transaction as the final check.
  async publish(userId: string, id: string): Promise<MemoryConsent | null> {
    return await this.sql.transaction(async () => {
      const claim = await this.sql.run(`UPDATE user_memory_consents SET status = 'pending'
        WHERE id = ? AND owner_id = ? AND status = 'pending' AND revoked_at IS NULL`, [id, userId])
      const job = await this.consent(userId, id)
      if (!claim.changes || !job) return job
      await this.repos.settings.memoryRetention(true)
      const settings = await this.repos.settings.memorySettings(userId, true)
      const member = await this.repos.projects.isProjectMember(userId, job.recipientProjectId)
      const lock = member && settings.useMemory && settings.recordMemory && job.expiresAt > this.now() &&
        await this.sql.run(`UPDATE user_memory_facts SET revision = revision WHERE owner_id = ?
          AND id = ? AND revision = ? AND scope = 'user' AND status = 'active'`, [userId, job.factId, job.revision])
      const source = lock && lock.changes ? await this.get(userId, job.factId) : null
      const now = this.now()
      const category = source && job.fields.includes('category') ? source.category : 'shared'
      const limits = settings.categoryRetentionMs
      const expiresAt = Math.min(job.expiresAt, source?.expiresAt ?? Infinity,
        Object.hasOwn(limits, category) ? now + limits[category] : Infinity)
      if (!source || !job.fields.includes('text') || settings.excludedCategories.includes(category) || expiresAt <= now) {
        await this.sql.run("UPDATE user_memory_consents SET status = 'cancelled' WHERE id = ? AND owner_id = ?", [id, userId])
        return { ...job, status: 'cancelled' as const }
      }
      const publishedFactId = this.newId()
      await this.insert({
        id: publishedFactId, revision: 1, ownerId: userId, scope: 'project', projectId: job.recipientProjectId,
        text: source.text, category,
        source: { kind: 'derived' }, derivedFromId: job.factId, createdAt: now, updatedAt: now, expiresAt, status: 'active'
      })
      await this.sql.run(`UPDATE user_memory_consents SET status = 'published', published_fact_id = ?
        WHERE id = ? AND owner_id = ?`, [publishedFactId, id, userId])
      return { ...job, publishedFactId, status: 'published' as const }
    })
  }

  async list(userId: string, filter: { scope?: string; category?: string; q?: string } = {}): Promise<MemoryFact[]> {
    const access = await this.readFilter(userId)
    if (!access) return []
    const args = [userId, userId, this.now(), ...access.excludedCategories]
    let where = ''
    if (filter.scope) { where += ' AND f.scope = ?'; args.push(filter.scope) }
    if (filter.category) { where += ' AND f.category = ?'; args.push(filter.category) }
    const rows = await this.sql.all<Row>(`SELECT f.* FROM user_memory_facts f
      WHERE f.owner_id = ? AND f.status = 'active' AND ${accessible}
      AND (f.expires_at IS NULL OR f.expires_at > ?)${access.clause}${where}
      ORDER BY f.updated_at DESC, f.id`, args)
    const query = filter.q?.toLowerCase()
    return rows.filter(r => !query || r.fact_text.toLowerCase().includes(query)).map(fact)
  }

  async get(userId: string, id: string): Promise<MemoryFactHistory | null> {
    const access = await this.readFilter(userId)
    if (!access) return null
    const revisions = (await this.sql.all<Row>(`SELECT f.* FROM user_memory_facts f
      WHERE f.id = ? AND f.owner_id = ? AND f.status <> 'forgotten' AND ${accessible}
      AND (f.expires_at IS NULL OR f.expires_at > ?)${access.clause}
      ORDER BY f.revision DESC`, [id, userId, userId, this.now(), ...access.excludedCategories])).map(fact)
    return revisions[0]?.status === 'active' ? { ...revisions[0], revisions } : null
  }

  private async insert(f: MemoryFact): Promise<void> {
    await this.sql.run(`INSERT INTO user_memory_facts
      (id, revision, owner_id, scope, project_id, conversation_id, task_id, category, fact_text,
       source_json, derived_from_id, created_at, updated_at, expires_at, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')`,
      [f.id, f.revision, f.ownerId, f.scope, f.projectId ?? null, f.conversationId ?? null,
        f.taskId ?? null, f.category, f.text, JSON.stringify(f.source), f.derivedFromId ?? null,
        f.createdAt, f.updatedAt, f.expiresAt ?? null])
  }

  async create(userId: string, input: CreateMemoryFact): Promise<MemoryFact | null> {
    return await this.sql.transaction(async () => {
      const { maxRetentionMs } = await this.repos.settings.memoryRetention(true)
      const settings = await this.repos.settings.memorySettings(userId, true)
      if (!settings.recordMemory || settings.excludedCategories.includes(input.category)) return null
      const { scope, conversationId, taskId, derivedFromId } = input
      let projectId = input.projectId
      if ((scope === 'conversation') !== !!conversationId || (scope === 'task') !== !!taskId) return null
      if (conversationId) {
        const c = await this.repos.chat.getConversation(userId, conversationId)
        if (!c || (projectId && c.projectId !== projectId)) return null
        projectId = c.projectId ?? undefined
      } else if ((scope === 'project' || scope === 'task') !== !!projectId) return null
      if (projectId && !await this.repos.projects.isProjectMember(userId, projectId)) return null
      if (taskId && !await this.sql.get('SELECT 1 FROM tasks WHERE id = ? AND project_id = ? AND done_at IS NULL',
        [taskId, projectId!])) return null

      const source = input.source ?? { kind: 'user_stated' }
      if ((source.kind === 'derived') !== !!derivedFromId) return null
      let deadline = input.expiresAt ?? Infinity
      if (derivedFromId) {
        // Serialize derivation with correction/erasure. Children cannot widen the parent's audience.
        const lock = await this.sql.run(`UPDATE user_memory_facts SET revision = revision
          WHERE id = ? AND owner_id = ? AND status = 'active'`, [derivedFromId, userId])
        if (!lock.changes) return null
        const parent = await this.get(userId, derivedFromId)
        if (!parent || parent.scope !== scope || parent.projectId !== projectId ||
          parent.conversationId !== conversationId || parent.taskId !== taskId) return null
        deadline = Math.min(deadline, parent.expiresAt ?? Infinity)
      }
      const now = this.now()
      const limits = settings.categoryRetentionMs
      const categoryMs = Object.hasOwn(limits, input.category) ? limits[input.category] : Infinity
      deadline = Math.min(deadline, now + categoryMs, now + (maxRetentionMs ?? Infinity))
      const created: MemoryFact = { ...input, expiresAt: Number.isFinite(deadline) ? deadline : undefined, projectId, source, id: this.newId(), ownerId: userId,
        revision: 1, createdAt: now, updatedAt: now, status: 'active' }
      await this.insert(created)
      return created
    })
  }

  private async descendants(userId: string, id: string): Promise<string[]> {
    const rows = await this.sql.all<{ id: string }>(`WITH RECURSIVE children(id) AS (
      SELECT id FROM user_memory_facts WHERE derived_from_id = ? AND owner_id = ?
      UNION
      SELECT f.id FROM user_memory_facts f JOIN children c ON f.derived_from_id = c.id WHERE f.owner_id = ?
    ) SELECT id FROM children`, [id, userId, userId])
    return rows.map(row => row.id)
  }

  async correct(userId: string, id: string, change: CorrectMemoryFact): Promise<MemoryFact | null | 'conflict'> {
    return await this.sql.transaction(async () => {
      await this.repos.settings.memoryRetention(true)
      if (!(await this.repos.settings.memorySettings(userId, true)).recordMemory) return null
      const current = await this.get(userId, id)
      if (!current) return null
      if (current.revision !== change.expectedRevision) return 'conflict'
      const now = this.now()
      const result = await this.sql.run(`UPDATE user_memory_facts SET status = 'superseded', updated_at = ?
        WHERE id = ? AND revision = ? AND owner_id = ? AND status = 'active'`,
        [now, id, change.expectedRevision, userId])
      if (!result.changes) return 'conflict'
      for (const child of await this.descendants(userId, id)) {
        await this.sql.run(`UPDATE user_memory_facts SET status = 'superseded', updated_at = ?
          WHERE id = ? AND owner_id = ? AND status = 'active'`, [now, child, userId])
      }
      const next = { ...current.revisions[0], text: change.text, revision: current.revision + 1,
        updatedAt: now, lastUsedAt: undefined }
      await this.insert(next)
      return next
    })
  }

  private async clearCopies(id: string) {
    const refs = await this.sql.all<{ conversation_id: string; turn_id: string }>(
      'SELECT conversation_id, turn_id FROM memory_turn_refs WHERE fact_id = ?', [id])
    await this.repos.chat.eraseMemorySnapshots(refs)
    await this.sql.run('DELETE FROM memory_turn_refs WHERE fact_id = ?', [id])
  }

  private async eraseTree(userId: string, id: string): Promise<ForgetMemoryResult> {
    const affected: ForgetMemoryResult['affected'] = []
    for (const target of [id, ...await this.descendants(userId, id)]) {
      const rows = await this.sql.all<{ id: string; revision: number }>(`UPDATE user_memory_facts
        SET status = 'forgotten', fact_text = '', category = '', source_json = '{}', last_used_at = NULL,
          disposition = NULL, parent_revision = NULL, archive_token = NULL, updated_at = ?
        WHERE owner_id = ? AND id = ? AND status <> 'forgotten' RETURNING id, revision`, [this.now(), userId, target])
      if (rows.length) {
        await this.clearCopies(target)
        await this.repos.freshness.eraseMemory(target)
        affected.push(...rows)
      }
    }
    return { affected }
  }

  private async managed(userId: string, id: string) {
    return await this.sql.get<Row>(`SELECT f.* FROM user_memory_facts f WHERE f.id = ? AND f.owner_id = ?
      AND (f.status = 'active' OR f.disposition IS NOT NULL) AND ${accessible}
      ORDER BY f.revision DESC LIMIT 1`, [id, userId, userId])
  }

  async forget(userId: string, id: string, expected?: number): Promise<ForgetMemoryResult | null | 'conflict'> {
    return await this.sql.transaction(async () => {
      const current = await this.managed(userId, id)
      if (!current) return null
      if (expected !== undefined && current.revision !== expected) return 'conflict' as const
      const lock = await this.sql.run(`UPDATE user_memory_facts SET revision = revision
        WHERE id = ? AND owner_id = ? AND revision = ? AND (status = 'active' OR disposition IS NOT NULL)`,
      [id, userId, current.revision])
      if (!lock.changes) return null
      await this.journal.append(userId, id)
      return await this.eraseTree(userId, id)
    })
  }

  async hold(userId: string, id: string, revision: number, state: 'archived' | 'revoked') {
    return await this.sql.transaction(async () => {
      const current = await this.managed(userId, id)
      if (!current || current.disposition === 'revoked') return null
      if (current.revision !== revision || current.disposition === state) return 'conflict' as const
      const update = async (target: string, version?: number) => {
        const saved = await this.sql.run(`UPDATE user_memory_facts SET status = 'superseded',
          disposition = ?, updated_at = ?, archive_token = ?,
          parent_revision = COALESCE(parent_revision, (SELECT MAX(p.revision) FROM user_memory_facts p
            WHERE p.id = user_memory_facts.derived_from_id AND p.owner_id = ?))
          WHERE id = ? AND owner_id = ? AND (status = 'active' OR (disposition = 'archived' AND ? = 'revoked'))
          ${version ? 'AND revision = ?' : ''}`, [state, this.now(), this.newId(), userId, target, userId, state,
          ...(version ? [version] : [])])
        if (saved.changes) await this.clearCopies(target)
        return saved.changes
      }
      if (!await update(id, revision)) return 'conflict' as const
      for (const child of await this.descendants(userId, id)) await update(child)
      return { id, revision, state }
    })
  }

  async held(userId: string) {
    // Held facts carry content, so pause and category exclusions apply as in list().
    const access = await this.readFilter(userId)
    if (!access) return []
    const rows = await this.sql.all<Row>(`SELECT f.* FROM user_memory_facts f WHERE f.owner_id = ?
      AND f.disposition IS NOT NULL AND ${accessible}${access.clause} ORDER BY f.updated_at DESC, f.id`,
    [userId, userId, ...access.excludedCategories])
    return rows.map(fact)
  }

  async candidate(userId: string, id: string) {
    const row = await this.managed(userId, id)
    if (!row || row.disposition !== 'archived') return null
    const now = this.now()
    const parent = row.derived_from_id ? await this.get(userId, row.derived_from_id) : null
    const allowed = (row.expires_at === null || row.expires_at > now) &&
      (!row.task_id || !!await this.sql.get('SELECT 1 FROM tasks WHERE id = ? AND done_at IS NULL', [row.task_id])) &&
      (!row.derived_from_id || !!parent && (parent.expiresAt === undefined || parent.expiresAt > now))
    return { fact: fact(row), allowed, token: row.archive_token, previous: row.parent_revision,
      parent: parent?.revision ?? null }
  }

  async finishCheck(userId: string, id: string, token: string, parent: number | null,
    report: import('@voicechat/shared').StudioRecheckReport) {
    return await this.sql.transaction(async () => {
      const current = await this.candidate(userId, id)
      if (!current) {
        await this.repos.freshness.appendReport({ ...report, itemId: '', revision: '' })
        return null
      }
      await this.repos.freshness.appendReport(report)
      if (!current.allowed || current.token !== token || current.parent !== parent) return false
      if (report.result !== 'passed') return true
      const saved = await this.sql.run(`UPDATE user_memory_facts SET status = 'active', disposition = NULL,
        archive_token = NULL, parent_revision = NULL, updated_at = ?
        WHERE owner_id = ? AND id = ? AND disposition = 'archived' AND archive_token = ?`,
      [this.now(), userId, id, token])
      return !!saved.changes
    })
  }

  // Resolve only the exact, still visible revisions used at dispatch. Inspection is not a use.
  async forTurn(userId: string, conversationId: string, turnId: string): Promise<MemoryFact[]> {
    const access = await this.readFilter(userId)
    if (!access) return []
    const rows = await this.sql.all<Row>(`SELECT f.* FROM memory_turn_refs r
      JOIN user_memory_facts f ON f.id = r.fact_id AND f.revision = r.revision
      JOIN conversations c ON c.id = r.conversation_id
      WHERE c.user_id = ? AND r.conversation_id = ? AND r.turn_id = ?
        AND (f.owner_id = ? OR (f.scope = 'project' AND f.project_id = c.project_id))
        AND f.status = 'active' AND (f.expires_at IS NULL OR f.expires_at > ?)
        AND ${accessible}${access.clause}
      ORDER BY f.updated_at DESC, f.id`,
    [userId, conversationId, turnId, userId, this.now(), userId, ...access.excludedCategories])
    return rows.map(fact)
  }

  async selectMemory({ userId, projectId, conversationId, taskId, turnId }: Context): Promise<MemoryFact[]> {
    const access = await this.readFilter(userId)
    if (!access) return []
    const now = this.now()
    return await this.sql.transaction(async () => {
      const rows = await this.sql.all<Row>(`SELECT f.* FROM user_memory_facts f
        WHERE f.status = 'active' AND (f.expires_at IS NULL OR f.expires_at > ?)
        AND ${accessible}${access.clause}
        AND ((f.scope = 'project' AND f.project_id = ?) OR
          (f.owner_id = ? AND (
            f.scope = 'user' OR
            (f.scope = 'conversation' AND f.conversation_id = ?
              AND COALESCE(f.project_id, '') = ?) OR
            (f.scope = 'task' AND f.project_id = ? AND f.task_id = ?
              AND EXISTS (SELECT 1 FROM tasks t WHERE t.id = f.task_id AND t.done_at IS NULL))
          )))
        ORDER BY f.updated_at DESC, f.id`,
        [now, userId, ...access.excludedCategories, projectId ?? null, userId, conversationId ?? null, projectId ?? '', projectId ?? null, taskId ?? null])
      const selected: MemoryFact[] = []
      for (const row of rows) {
        const used = await this.sql.run(`UPDATE user_memory_facts SET last_used_at = ?
          WHERE id = ? AND revision = ? AND status = 'active'`, [now, row.id, row.revision])
        if (used.changes && turnId && conversationId) {
          await this.sql.run(`INSERT INTO memory_turn_refs (fact_id, revision, conversation_id, turn_id)
            VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`, [row.id, row.revision, conversationId, turnId])
        }
        if (used.changes) selected.push({ ...fact(row), lastUsedAt: now })
      }
      return selected
    })
  }
}
