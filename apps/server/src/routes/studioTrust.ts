import type { FastifyReply, FastifyRequest } from 'fastify'
import { uid } from '@sislexa/identity/server/users/auth'
import { z } from 'zod'
import { sharedModeAvailable, type LabRun, type LabVariant, type SnapshotBlock,
  type StudioItemTrust, type StudioTrustQuery, type TurnStage, type UsageScope } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { operatorModeAllowed, sharedModeViewer } from '../sharedModes/access.js'
import { collectItems, type CatalogOptions } from '../studio/itemSources.js'
import { sourceOf } from '../studio/itemVersions.js'
import { trustReports, confirmed, type TrustEvidence } from '../studio/confirmations.js'
import { StudioFreshnessService } from '../studio/freshness.js'
import { thresholds, minimumGroupSize } from '../studio/trustLevels.js'
import { digest, snapshotItems } from '../turnSnapshots.js'
import { redact } from '../operator/operatorMcp.js'
import { labSavings } from '../studioUsageSavings.js'

const selector = z.string().min(1).max(512).optional()
const query = z.object({ task: selector, provider: selector, model: selector, coreVersion: selector,
  mode: selector,
  environment: z.enum(['work', 'lab']).default('work') }).strict()
const consent = z.object({ version: z.string().min(1).max(512), enabled: z.boolean() }).strict()

interface Target {
  usageId: string
  hash: string
  modeId?: string
  revision?: string
  modeVersion?: number
  since: number
}

function workTask(events: TurnStage[], blocks: SnapshotBlock[], kind: string | null, mode: string) {
  const tools = events.filter(e => e.kind === 'tool').map(e => e.toolName?.toLowerCase() ?? '')
  const make = kind === 'make' || mode === 'make'
  if (mode === 'make-ui-test' || tools.some(name => /(?:^|__)make_preview(?:_|$)/.test(name)) ||
      (make && (blocks.some(b => b.itemIds.includes('builtin.mode.preview')) ||
        tools.some(name => /(?:^|__)(?:browser|preview)_/.test(name))))) return 'make-preview'
  if (tools.some(name => /(?:^|__)make_order(?:_|$)/.test(name))) return 'make-order'
  if (make) return 'make'
  const actions = new Set(events.filter(e => e.kind === 'model').flatMap(e =>
    (e.claims ?? []).map(claim => claim.actionClass)))
  return actions.size ? mode + ':' + [...actions].sort().join('+') : mode
}

async function applications(db: VoiceChatDb, user: string, tenant: string, environment: UsageScope,
  target: Target, now: number, filter: StudioTrustQuery): Promise<TrustEvidence[]> {
  const rows = await db.chat.studioTrustAttempts(user, tenant, environment, target, now)
  const experiments = new Map<string, { runs: LabRun[]; variants: LabVariant[]; tasks: Map<string, string> }>()
  const result: TrustEvidence[] = []
  for (const row of rows) {
    if (target.modeVersion !== undefined && row.modeversion != null && Number(row.modeversion) !== target.modeVersion) continue
    if ((filter.provider && filter.provider !== row.provider) || (filter.model && filter.model !== row.model) ||
        (filter.coreVersion && filter.coreVersion !== row.core)) continue
    const blocks: SnapshotBlock[] = JSON.parse(row.blocks)
    if (!blocks.some(b => b.itemIds.includes(target.usageId))) continue

    const events: TurnStage[] = JSON.parse(row.events)
    let task = workTask(events, blocks, row.kind, row.mode)
    let run: LabRun | undefined
    let tokensSaved: number | null = null
    if (row.experiment) {
      let lab = experiments.get(row.experiment)
      if (!lab) {
        const exp = await db.chat.getLabExperiment(user, row.experiment)
        if (!exp) continue
        lab = { tasks: new Map(exp.spec.tasks.map(t => [t.id, 'lab-' + digest(JSON.stringify(t))])),
          variants: exp.spec.variants, runs: await db.chat.listLabRuns(row.experiment) }
        experiments.set(row.experiment, lab)
      }
      run = lab.runs.find(r => r.id === row.run)
      if (!run || run.status === 'running' || run.status === 'queued') continue
      const taskKey = lab.tasks.get(run.taskId)
      if (!taskKey) continue
      task = taskKey
      const savings = labSavings(lab.variants, lab.runs, run.id).get(target.usageId)
      if (savings) tokensSaved = -savings.tokens
    }
    if (filter.task && filter.task !== task) continue
    result.push({ context: { task, provider: row.provider, model: row.model, coreVersion: row.core },
      dependency: JSON.stringify([row.schemas, row.ordering, row.knowledge]),
      user, series: row.series, fingerprint: row.fingerprint,
      lab: !!run, synthetic: !!run || row.synthetic === 'true' || row.synthetic === 1,
      turn: row.turn, attempt: row.attempt, at: Number(row.at), project: row.project,
      model: row.model, success: row.status === 'completed' && confirmed(events, run), tokensSaved })
  }
  return result
}

export async function studioTrustRoute(db: VoiceChatDb, opts: CatalogOptions, req: FastifyRequest,
  reply: FastifyReply, id: string, clock: () => number = Date.now) {
  const missing = () => reply.code(404).send({ error: 'item_not_found' })
  const invalid = () => reply.code(400).send({ error: 'invalid_request' })
  const parsed = query.safeParse(req.query)
  if (!parsed.success) return invalid()
  const { mode, environment } = parsed.data
  const user = uid(req)
  const tenant = req.user?.account?.tenantId ?? (await db.identity.getAccountAccess(user))?.tenant.id
  const catalog = await collectItems(db, user, tenant, mode, opts)
  const item = catalog?.item(id)
  if (!catalog || !item || !tenant) return missing()
  const source = sourceOf(catalog, id)
  const body = catalog.body(id)!
  const usageId = body.usageId
  let target: Target | undefined
  if (usageId && source.group === 'mode' && source.mode) {
    const current = snapshotItems([], source.set).get(usageId)
    if (current) target = { usageId, hash: current.hash, modeId: source.mode.id, modeVersion: source.mode.version, since: source.mode.updatedAt }
  } else if (usageId && body.text !== null) {
    if (source.builtin) target = { usageId, hash: digest(body.text), revision: item.version, since: 0 }
    else if (source.group === 'personal') target = { usageId, hash: digest(redact(body.text)), since: 0 }
  }

  const prefix = 'studio.trust.' + digest(JSON.stringify([tenant, id, item.version, target?.hash, environment])) + '.'
  const key = prefix + digest(user)
  if (req.method === 'PUT') {
    const input = consent.safeParse(req.body)
    if (!input.success || !target?.modeId) return invalid()
    if (input.data.version !== item.version) return reply.code(409).send({ error: 'revision_conflict' })
    await db.settings.setAppConfig(key, input.data.enabled ? user : '')
  }
  const now = clock()
  const freshnessId = target?.modeId ?? source.builtin?.id
  const baseline = freshnessId ? await new StudioFreshnessService(db).trustBaseline(freshnessId,
    target?.modeVersion === undefined ? item.version : String(target.modeVersion)) : undefined
  const own = target ? await applications(db, user, tenant, environment, target, now, parsed.data) : []
  const contributors = new Set(target?.modeId ? await db.settings.studioTrustContributors(prefix) : [])
  const community: TrustEvidence[] = []
  if (target?.modeId && source.mode && contributors.size >= minimumGroupSize) {
    for (const author of contributors) {
      if (author === user) { community.push(...own); continue }
      const viewer = await sharedModeViewer(db, author)
      if (!viewer.active || !sharedModeAvailable(source.mode, viewer) ||
        (source.mode.assistantMode === 'operator' && !await operatorModeAllowed(db, source.mode, viewer)) ||
        (await db.identity.getAccountAccess(author, tenant))?.tenant.id !== tenant) continue
      community.push(...await applications(db, author, tenant, environment, target, now, parsed.data))
    }
  }
  return { itemId: id, version: item.version, environment, accessScope: item.scope, supported: !!target,
    sharingEnabled: contributors.has(user), minimumGroupSize, thresholds,
    ...trustReports(own, community, now, baseline) } satisfies StudioItemTrust
}
