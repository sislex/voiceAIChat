import type { FastifyReply, FastifyRequest } from 'fastify'
import { uid } from '@sislexa/identity/server/users/auth'
import { z } from 'zod'
import { sharedModeAvailable, type LabRun, type LabVariant, type SnapshotBlock,
  type StudioItemTrust, type UsageScope } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { operatorModeAllowed, sharedModeViewer } from '../sharedModes/access.js'
import { collectItems, type CatalogOptions } from '../studio/itemSources.js'
import { sourceOf } from '../studio/itemVersions.js'
import { confirmations, confirmed, type Application } from '../studio/confirmations.js'
import { thresholds, minimumGroupSize } from '../studio/trustLevels.js'
import { digest, snapshotItems } from '../turnSnapshots.js'
import { redact } from '../operator/operatorMcp.js'
import { labSavings } from '../studioUsageSavings.js'

const query = z.object({ mode: z.string().min(1).max(512).optional(),
  environment: z.enum(['work', 'lab']).default('work') }).strict()
const consent = z.object({ version: z.string().min(1).max(512), enabled: z.boolean() }).strict()

interface Target {
  usageId: string
  hash: string
  modeId?: string
  revision?: string
  since: number
}

async function applications(db: VoiceChatDb, user: string, tenant: string, environment: UsageScope,
  target: Target, now: number): Promise<Application[]> {
  const rows = await db.chat.studioTrustAttempts(user, tenant, environment, target, now)
  const experiments = new Map<string, { runs: LabRun[]; variants: LabVariant[] }>()
  const result: Application[] = []
  for (const row of rows) {
    const blocks: SnapshotBlock[] = JSON.parse(row.blocks)
    if (!blocks.some(b => b.itemIds.includes(target.usageId))) continue

    let run: LabRun | undefined
    let tokensSaved: number | null = null
    if (row.experiment) {
      let lab = experiments.get(row.experiment)
      if (!lab) {
        const exp = await db.chat.getLabExperiment(user, row.experiment)
        if (!exp) continue
        lab = { variants: exp.spec.variants, runs: await db.chat.listLabRuns(row.experiment) }
        experiments.set(row.experiment, lab)
      }
      run = lab.runs.find(r => r.id === row.run)
      if (!run || run.status === 'running' || run.status === 'queued') continue
      const savings = labSavings(lab.variants, lab.runs, run.id).get(target.usageId)
      if (savings) tokensSaved = -savings.tokens
    }
    result.push({ user, series: row.series, fingerprint: row.fingerprint,
      lab: !!run, synthetic: !!run || row.synthetic === 'true' || row.synthetic === 1, turn: row.turn, attempt: row.attempt, at: Number(row.at), project: row.project,
      model: row.model, success: row.status === 'completed' && confirmed(JSON.parse(row.events), run), tokensSaved })
  }
  return result
}

export async function studioTrustRoute(db: VoiceChatDb, opts: CatalogOptions, req: FastifyRequest,
  reply: FastifyReply, id: string) {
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
    if (current) target = { usageId, hash: current.hash, modeId: source.mode.id, since: source.mode.updatedAt }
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
  const now = Date.now()
  const own = target ? await applications(db, user, tenant, environment, target, now) : []
  const contributors = new Set(target?.modeId ? await db.settings.studioTrustContributors(prefix) : [])
  const community: Application[] = []
  if (target?.modeId && source.mode && contributors.size >= minimumGroupSize) {
    for (const author of contributors) {
      if (author === user) { community.push(...own); continue }
      const viewer = await sharedModeViewer(db, author)
      if (!viewer.active || !sharedModeAvailable(source.mode, viewer) ||
        (source.mode.assistantMode === 'operator' && !await operatorModeAllowed(db, source.mode, viewer)) ||
        (await db.identity.getAccountAccess(author, tenant))?.tenant.id !== tenant) continue
      community.push(...await applications(db, author, tenant, environment, target, now))
    }
  }
  return { itemId: id, version: item.version, environment, accessScope: item.scope, supported: !!target,
    sharingEnabled: contributors.has(user), minimumGroupSize, thresholds,
    personal: confirmations(own, now, false)!, community: confirmations(community, now, true) } satisfies StudioItemTrust
}
