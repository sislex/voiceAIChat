import { cubeDraft, compareCube, runCube } from '../studio/skillCube.js'
import { studioConstraint } from './studioConstraint.js'
import { createHash, randomUUID } from 'node:crypto'
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify'
import { z } from 'zod'
import { uid } from '@sislexa/identity/server/users/auth'
import { studioComponentChoices, studioSkillTerms as terms, type StudioLibrarySkill, type StudioSkillRevision,
  type StudioSkillModeration, type StudioSkillSharingStatus } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { recommendStudioSkills } from '../studio/routing.js'
import { recurring, journalError, analogues, contradictions, crossCheck, evidence, instructions, metrics, type Skill } from '../studio/skills.js'

const id = z.string().trim().min(1).max(128)
const version = z.number().int().positive().max(2147483646)
const method = z.object({
  goal: z.enum(terms.goal), input: z.enum(terms.input), output: z.enum(terms.output),
  algorithm: z.array(z.enum(terms.algorithm)).min(2).max(12),
  tools: z.array(z.enum(terms.tools)).max(5), conditions: z.array(z.enum(terms.conditions)).max(8)
}).strict().transform(m => ({ ...m, tools: [...new Set(m.tools)].sort(), conditions: [...new Set(m.conditions)].sort() }))
const submission = z.object({ expectedVersion: version, text: z.string().max(1024), audience: z.literal('everyone'),
  consent: z.boolean(), materialRights: z.boolean(), aggregates: z.boolean() }).strict()
const sharing = z.union([
  z.object({ mode: z.enum(['private', 'manual', 'suggest']) }).strict(),
  submission.omit({ expectedVersion: true }).extend({ mode: z.literal('automatic') })
])
const proposal = z.object({ knowledgeId: id, version, method, experimentId: id.optional(), sharing: sharing.optional() }).strict()
const recurrence = z.object({ observations: z.array(z.object({ conversationId: id.nullish(), turnId: id, method }).strict()).min(1).max(100) }).strict()
const action = z.object({ expectedVersion: version, reason: z.string().trim().min(1).max(512) }).strict()
const cubeDecision = z.discriminatedUnion('action', [
  action.extend({ action: z.literal('approve'), reason: action.shape.reason.default('pilot_approved') }),
  action.extend({ action: z.literal('reject') })
])
const moderation = z.union([
  action.extend({ action: z.literal('verify'), experimentId: id }),
  action.extend({ action: z.enum(['publish', 'reject']) }),
  action.extend({ action: z.literal('dependency'), dependency: z.string().regex(/^[1-9][0-9]{0,8}$/) }),
  action.extend({ action: z.literal('rollback'), version })
])
const missing = (r: FastifyReply) => r.code(404).send({ error: 'not_found' })
const invalid = (r: FastifyReply) => r.code(400).send({ error: 'invalid_request' })
const conflict = (r: FastifyReply) => r.code(409).send({ error: 'revision_conflict' })
const tenant = (req: FastifyRequest) => req.user?.account?.tenantId ?? ''
function sharingPolicy() {
  const tenants = (process.env.VC_STUDIO_SKILL_TENANTS ?? '').split(',').map(s => s.trim()).filter(Boolean)
  const configured = process.env.VC_STUDIO_SKILL_SHARING || (tenants.length ? 'tenants' : 'off')
  const mode = configured === 'installation' || configured === 'tenants' ? configured : 'off'
  return { mode, scopes: mode === 'installation' ? [''] : mode === 'tenants' ? tenants : [] } as const
}
const reviewTenant = (org: string) => sharingPolicy().mode === 'installation' ? '' : org
const allowed = (org: string) => skillLibraryScopes(org).length > 0
export function skillLibraryScopes(org: string) {
  const { mode, scopes } = sharingPolicy()
  return mode === 'installation' || scopes.includes(org) ? scopes : []
}
// Preserve existing tenant review IDs and allow the same revision in a separate installation library.
const reviewId = (key: string) => createHash('sha256')
  .update((sharingPolicy().mode === 'installation' ? 'installation:' : '') + key).digest('hex')
const admin = (req: FastifyRequest) => req.user?.role === 'admin'
const weak = (model: string) => (process.env.VC_STUDIO_WEAK_MODELS ?? '').toLowerCase().split(',').map(s => s.trim()).includes(model)
type Params = { Params: { id: string } }

function publicSkill({ id, version, method, text, dependency }: Skill): StudioLibrarySkill {
  return { id, version, method, text, dependency }
}
function revision(row: Skill): StudioSkillRevision {
  const { state, decision, reason, createdAt, matches, confirmations, metrics } = row
  return { ...publicSkill(row), cube: row.cube, sharingMode: row.sharingMode, transfer: row.transfer, state, decision, reason, createdAt, matches, confirmations, metrics }
}

export function registerStudioSkills(app: FastifyInstance, db: VoiceChatDb, now = Date.now) {
  const root = '/api/studio/skills'
  const own = (req: FastifyRequest, key?: string) =>
    db.kb.studioSkills('private', [tenant(req)], uid(req), key, !!key)
  const reviews = (key?: string) =>
    db.kb.studioSkills('review', sharingPolicy().scopes, null, key, !!key)
  const library = () =>
    db.kb.studioSkills('library', sharingPolicy().scopes, null)
  async function save(row: Skill, reply: FastifyReply) {
    try {
      if (!await db.kb.appendStudioSkill(row)) return conflict(reply)
    } catch (error) {
      return studioConstraint(reply, error, 'skill')
    }
    return revision(row)
  }

  app.get(root + '/status', async (req, reply) => {
    const { mode, scopes } = sharingPolicy()
    const enabled = allowed(tenant(req))
    const status: StudioSkillSharingStatus = {
      mode, enabled, moderator: enabled && admin(req),
      reason: enabled ? null : scopes.length ? 'tenant_not_allowed' : 'installation_disabled'
    }
    return reply.header('Cache-Control', 'private, no-store').send(status)
  })

  const moderator = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!admin(req) || !allowed(tenant(req))) return missing(reply)
  }
  type TransferRequest = FastifyRequest<Params> & { candidate?: Skill }
  const authorizeTransfer = async (req: TransferRequest, reply: FastifyReply) => {
    const [row] = await own(req, req.params.id)
    if (!row) return missing(reply)
    req.candidate = row
    const input = submission.safeParse(req.body)
    if (!input.success) return invalid(reply)
    if (!input.data.consent || !input.data.materialRights || !allowed(tenant(req))) {
      return reply.code(403).send({ error: 'permission_required' })
    }
  }
  const authorizeProposal = async (req: FastifyRequest, reply: FastifyReply) => {
    const input = proposal.safeParse(req.body)
    if (!input.success) return invalid(reply)
    const { knowledgeId, sharing } = input.data
    const source = (await db.kb.studioKnowledge(uid(req), null, knowledgeId))?.[0]
    if (!source || source.scope !== 'personal' || source.owner !== uid(req)) return missing(reply)
    if (!source.enabled || source.version !== input.data.version) return conflict(reply)
    if (sharing?.mode === 'automatic' && (!sharing.consent || !sharing.materialRights || !allowed(tenant(req)))) {
      return reply.code(403).send({ error: 'permission_required' })
    }
  }

  const permission = submission.pick({ expectedVersion: true, consent: true, materialRights: true })
  const offer = permission.extend({ audience: z.literal('pilot'), text: z.string().max(1024) })
  async function currentSources(row: Skill) {
    if (!row.sources.length) return false
    for (const source of row.sources) {
      const current = (await db.kb.studioKnowledge(row.owner, null, source.knowledgeId))?.[0]
      if (!current?.enabled || current.scope !== 'personal' || current.owner !== row.owner ||
          current.version !== source.version) return false
    }
    return true
  }

  for (const operation of ['draft', 'compare', 'propose'] as const) {
    const proposing = operation === 'propose'
    const authorize = async (req: TransferRequest, reply: FastifyReply) => {
      reply.header('Cache-Control', 'private, no-store')
      const parsed = (proposing ? offer : permission).safeParse(req.body)
      if (!parsed.success) return invalid(reply)
      const [row] = await own(req, req.params.id)
      if (!row) return missing(reply)
      const input = parsed.data
      if (!input.consent || !input.materialRights || (proposing && !allowed(row.tenant))) {
        return reply.code(403).send({ error: 'permission_required' })
      }
      if (row.version !== input.expectedVersion || !['observation', 'candidate'].includes(row.state) ||
          ('text' in input && input.text !== row.text) || !await currentSources(row)) return conflict(reply)
      req.candidate = row
    }
    app.post<Params>(root + '/:id/cube/' + operation, { preHandler: authorize }, async (req: TransferRequest, reply) => {
      const row = req.candidate!
      const draft = cubeDraft(row)
      if (!draft) return reply.code(422).send({ error: 'unsupported_method' })
      if (operation === 'draft') return draft
      const comparison = compareCube(draft)
      if (operation === 'compare') return comparison
      if (!comparison.eligible) return reply.code(409).send({ error: 'cube_check_failed', comparison })
      return save({
        id: reviewId('cube:' + row.id + ':' + row.version), sourceTenant: row.tenant,
        version: 1, kind: 'review', actor: row.owner, owner: row.owner, tenant: reviewTenant(row.tenant),
        origin: { id: row.id, version: row.version }, method: draft.method, text: draft.text,
        dependency: row.dependency, createdAt: now(), decision: row.decision, state: 'checking',
        reason: 'cube_proposal', confirmations: ['owner_reviewed', 'material_rights', 'pilot'],
        sources: [], trials: [], excludedTasks: [], matches: [], aggregates: false, metrics: metrics([]),
        cube: { audience: 'pilot', draft, comparison }
      }, reply)
    })
  }

  const authorizeDecision = async (req: TransferRequest, reply: FastifyReply) => {
    const [row] = await reviews(req.params.id)
    if (!row?.cube || row.owner === uid(req)) return missing(reply)
    const input = cubeDecision.safeParse(req.body)
    if (!input.success) return reply.code(400).send({
      error: 'invalid_request',
      message: 'Use approve or reject with the numeric review expectedVersion. Rejection requires a reason.',
      issues: input.error.issues.map(({ path, message }) => ({ field: path.join('.') || 'body', message }))
    })
    if (row.state !== 'checking' || row.version !== input.data.expectedVersion) {
      return reply.code(409).send({ error: 'revision_conflict', message: 'Refresh the checking review in the moderator queue.' })
    }
    if (input.data.action === 'approve') {
      const [source] = await db.kb.studioSkills('private', [row.sourceTenant ?? row.tenant], row.owner, row.origin!.id)
      if (!source || source.version !== row.origin!.version || !await currentSources(source)) {
        return reply.code(409).send({ error: 'revision_conflict', message: 'The private skill or its knowledge changed. Submit a new proposal.' })
      }
      if (!compareCube(row.cube.draft).eligible) return reply.code(409).send({ error: 'cube_check_failed' })
    }
    req.body = input.data
    req.candidate = row
  }
  app.post<Params>(root + '/admin/:id/cube', { preHandler: [moderator, authorizeDecision] }, async (req: TransferRequest, reply) => {
    const row = req.candidate!
    const { action: decision, reason } = req.body as z.infer<typeof cubeDecision>
    const next = { ...row, version: row.version + 1, actor: uid(req), createdAt: now(), reason }
    if (decision === 'reject') return save({ ...next, state: 'rejected' }, reply)
    const report = { version: next.version, runs: 0, invalidInputs: 0, errors: 0, steps: 0 }
    return save({ ...next, state: 'confirmed', cube: { ...row.cube!, report } }, reply)
  })

  const pilot = async (req: TransferRequest, reply: FastifyReply) => {
    reply.header('Cache-Control', 'private, no-store')
    if (!allowed(tenant(req))) return missing(reply)
    const [row] = await db.kb.studioSkills('review', [reviewTenant(tenant(req))], null, req.params.id)
    if (row?.state !== 'confirmed' || !row.cube?.report) return missing(reply)
    req.candidate = row
  }
  app.get<Params>(root + '/:id/cube/pilot', { preHandler: pilot }, async (req: TransferRequest) => req.candidate!.cube)
  app.post<Params>(root + '/:id/cube/pilot', { preHandler: pilot }, async (req: TransferRequest, reply) => {
    const input = z.object({ expectedVersion: version, values: z.array(z.unknown()).max(100) }).strict().safeParse(req.body)
    if (!input.success) return invalid(reply)
    const row = req.candidate!
    const report = { ...row.cube!.report! }
    if (input.data.expectedVersion !== report.version) return conflict(reply)
    const { values } = input.data
    const { result, steps } = runCube(values, row.cube!.draft)
    report.runs++
    report.steps += steps
    if (result === 'invalid') report.invalidInputs++
    if (result !== runCube(values).result) report.errors++
    if (!await db.kb.updateCubeReport(row, report)) return conflict(reply)
    return { result, report }
  })

  app.post(root + '/component', async (req, reply) => {
    const input = z.object({ need: z.string() }).strict().safeParse(req.body)
    if (!input.success || !Object.hasOwn(studioComponentChoices, input.data.need)) return invalid(reply)
    return studioComponentChoices[input.data.need as keyof typeof studioComponentChoices]
  })

  type AnalysisRequest = FastifyRequest & { recurringGroups?: Awaited<ReturnType<typeof recurring>> }
  const authorizeObservations = async (req: AnalysisRequest, reply: FastifyReply) => {
    const input = recurrence.safeParse(req.body)
    if (!input.success) return invalid(reply)
    const catalog = [...await own(req), ...(allowed(tenant(req)) ? await library() : [])]
    const groups = await recurring(db, uid(req), input.data.observations, catalog)
    if (!groups) return missing(reply)
    req.recurringGroups = groups
  }
  app.post(root + '/recurring', { preHandler: authorizeObservations }, async (req: AnalysisRequest, reply) => {
    return reply.header('Cache-Control', 'private, no-store').send({ groups: req.recurringGroups })
  })

  app.post(root + '/preview', async (req, reply) => {
    const input = method.safeParse(req.body)
    if (!input.success) return invalid(reply)
    return { text: instructions(input.data), audience: 'everyone', allowed: allowed(tenant(req)) }
  })

  app.post(root, { preHandler: authorizeProposal }, async (req, reply) => {
    const input = proposal.safeParse(req.body)
    if (!input.success) return invalid(reply)
    const { knowledgeId, version, method, experimentId } = input.data
    const owner = uid(req)
    const sharing = input.data.sharing
    const text = instructions(method)
    const incoming = experimentId ? await evidence(db, owner, experimentId, text) : []
    if (!incoming) return missing(reply)
    if (experimentId && !incoming.length) return invalid(reply)
    if (sharing?.mode === 'automatic') {
      if (sharing.text !== text || !experimentId || !incoming.every(t => t.passed)) return conflict(reply)
      const error = await journalError(db, owner, experimentId)
      if (error) return reply.code(409).send({ error })
    }
    const published = allowed(tenant(req)) ? await library() : []
    const existing = published.find(row => instructions(row.method) === text)
    if (existing) return reply.code(409).send({ error: 'existing_skill', skillId: existing.id })
    const rows = await own(req)
    const matches = analogues(method, metrics(incoming), [...rows, ...published])
    const prior = rows.find(row => row.text === text && row.state !== 'rejected')
    const extension = !prior && matches.find(m => m.scores.algorithm && m.scores.tools === 1 &&
      !rows.some(r => r.id === m.id && r.state === 'rejected'))
    if (extension) return reply.code(409).send({ error: 'extend_skill', skillId: extension.id })
    const trials = [...new Map([...(prior?.trials ?? []), ...incoming].map(t => [t.run, t])).values()]
    const data = metrics(trials)
    const conflicts = contradictions(trials)
    const checks = conflicts.length ? await crossCheck(db, owner, conflicts) : []
    const similar = matches[0]?.scores
    const failed = incoming.length && !incoming.some(r => r.passed)
    const decision = conflicts.length || failed ? 'reject' : prior
      ? data.coverage > prior.metrics.coverage ? 'test' : 'statistics'
      : !similar ? 'new' : similar.algorithm && similar.tools === 1 ? 'addition' : 'alternative'
    const sources = (prior?.sources ?? []).filter(s => s.knowledgeId !== knowledgeId)
    sources.push({ knowledgeId, version })
    const row: Skill = {
      id: prior?.id ?? randomUUID(), version: (prior?.version ?? 0) + 1, method, text, metrics: data,
      state: conflicts.length ? 'checking' : failed ? 'rejected' : data.coverage ? 'candidate' : 'observation',
      decision, reason: conflicts.length ? 'contradictory_results' : failed ? 'failed_controls' :
        ({ new: 'no_analogue', test: 'extended_coverage', statistics: 'same_method', addition: 'changed_conditions',
          alternative: 'different_steps_or_tools', reject: 'failed_controls' })[decision],
      matches, sources, trials, confirmations: [...trials.map(t => t.run), ...checks], dependency: '1',
      createdAt: now(), kind: 'private', owner, actor: owner, tenant: tenant(req), aggregates: false, excludedTasks: []
    }
    row.sharingMode = sharing?.mode ?? 'private'
    if (sharing?.mode === 'suggest' && allowed(row.tenant) && row.state === 'candidate') {
      row.transfer = { audience: 'everyone', text, status: 'suggested' }
    }
    if (sharing?.mode !== 'automatic') return save(row, reply)
    if (row.state !== 'candidate' || data.quality !== 1) return conflict(reply)
    return submit(row, sharing.aggregates, reply, true)
  })

  app.get(root + '/mine', async (req, reply) => {
    const rows = await own(req)
    const submissions = allowed(tenant(req))
      ? await db.kb.studioSkills('review', [reviewTenant(tenant(req))], uid(req)) : []
    return reply.header('Cache-Control', 'private, no-store').send({
      items: rows.map(revision),
      submissions: submissions.map(({ id, version, origin, state }) => ({ id, version, origin, state }))
    })
  })

  app.get<Params>(root + '/:id/history', async (req, reply) => {
    const rows = await own(req, req.params.id)
    if (!rows.length) return missing(reply)
    return reply.header('Cache-Control', 'private, no-store').send({
      items: rows.map(row => ({ ...revision(row), sources: row.sources }))
    })
  })

  app.post<Params>(root + '/:id/submit', { preHandler: authorizeTransfer }, async (req: TransferRequest, reply) => {
    const row = req.candidate!
    const { text, expectedVersion, aggregates } = submission.parse(req.body)
    if (row.version !== expectedVersion || row.text !== text || row.state !== 'candidate') return conflict(reply)
    return submit(row, aggregates, reply, false)
  })

  async function submit(row: Skill, aggregates: boolean, reply: FastifyReply, automatic: boolean) {
    const text = instructions(row.method)
    for (const source of row.sources) {
      const current = (await db.kb.studioKnowledge(row.owner, null, source.knowledgeId))?.[0]
      if (!current || current.owner !== row.owner || current.scope !== 'personal') return missing(reply)
      if (!current.enabled || current.version !== source.version) return conflict(reply)
    }
    const data = aggregates ? row.metrics : metrics([])
    const matches = analogues(row.method, data, await library())
    const review: Skill = {
      id: reviewId(row.id + ':' + row.version),
      version: 1, kind: 'review', actor: row.owner, owner: row.owner, tenant: reviewTenant(row.tenant),
      origin: { id: row.id, version: row.version }, method: row.method, text, dependency: row.dependency,
      createdAt: now(), decision: row.decision, state: 'checking', reason: automatic ? 'automatic_submission' : 'manual_submission',
      confirmations: ['owner_reviewed', 'material_rights', 'everyone', sharingPolicy().mode === 'installation' ? 'installation_allowed' : 'organization_allowed'],
      sources: [], trials: [], excludedTasks: row.trials.map(t => t.task), matches, aggregates, metrics: data
    }
    if (!automatic) return save(review, reply)
    row.transfer = { audience: 'everyone', text, status: 'submitted', reviewId: review.id }
    try {
      if (!await db.kb.appendStudioSkillPair(row, review)) return conflict(reply)
    } catch (error) {
      return studioConstraint(reply, error, 'skill')
    }
    return revision(row)
  }

  app.get<Params>(root + '/admin/:id/history', { preHandler: moderator }, async (req, reply) => {
    const rows = await reviews(req.params.id)
    if (!rows.length) return missing(reply)
    return reply.header('Cache-Control', 'private, no-store').send({
      items: rows.map(row => ({ ...revision(row), moderator: row.version > 1 ? row.actor : null }))
    })
  })

  app.post<Params>(root + '/admin/:id', { preHandler: moderator }, async (req, reply) => {
    if (cubeDecision.safeParse(req.body).data?.action === 'approve') {
      return reply.code(400).send({ error: 'invalid_request', message: 'Approve a pilot at /api/studio/skills/admin/:id/cube.' })
    }
    const parsed = moderation.safeParse(req.body)
    if (!parsed.success) return invalid(reply)
    const input: StudioSkillModeration = parsed.data
    const history = await reviews(req.params.id)
    const [row] = history
    const actor = uid(req)
    if (!row || row.cube || row.owner === actor) return missing(reply)
    if (row.version !== input.expectedVersion) return conflict(reply)
    const next = { ...row, actor, version: row.version + 1, reason: input.reason, createdAt: now() }
    if (input.action === 'reject') return save({ ...next, state: 'rejected' }, reply)
    if (!allowed(row.tenant) || row.state === 'rejected') return conflict(reply)
    if (input.action === 'dependency') {
      if (row.dependency === input.dependency) return conflict(reply)
      return save({ ...next, dependency: input.dependency, state: 'stale', trials: [],
        text: instructions(row.method) + '\nDependency revision: ' + input.dependency + '.',
        metrics: metrics([]), confirmations: [] }, reply)
    }
    if (input.action === 'publish' || input.action === 'rollback') {
      const existing = (await library()).find(other => other.id !== row.id &&
        instructions(other.method) === instructions(row.method))
      if (existing) return reply.code(409).send({ error: 'existing_skill', skillId: existing.id })
    }
    if (input.action === 'rollback') {
      const target = history.find(r => r.version === input.version)
      if (!target || !['confirmed', 'published'].includes(target.state) || !target.trials.some(t => weak(t.model))) return conflict(reply)
      return save({ ...target, actor, version: next.version, createdAt: next.createdAt, reason: input.reason,
        confirmations: [...target.confirmations, 'rollback:' + target.version] }, reply)
    }
    if (input.action === 'publish') {
      if (row.state !== 'confirmed' || !row.trials.some(t => weak(t.model))) return conflict(reply)
      return save({ ...next, state: 'published' }, reply)
    }
    if (input.action !== 'verify' || !['checking', 'stale'].includes(row.state)) return conflict(reply)
    const trials = await evidence(db, actor, input.experimentId, row.text)
    if (!trials) return missing(reply)
    const data = metrics(trials)
    if (!trials.length || trials.some(t => row.excludedTasks.includes(t.task)) ||
        history.some(r => r.trials.some(t => t.experiment === input.experimentId))) return invalid(reply)
    if (contradictions(trials).length) {
      const checks = await crossCheck(db, actor, contradictions(trials))
      return save({ ...next, state: 'checking', trials, metrics: data,
        confirmations: [...row.confirmations, ...checks] }, reply)
    }
    const models = new Set(trials.map(t => t.model))
    const passed = data.quality === 1 && data.coverage >= 2 && models.size >= 2 &&
      trials.some(t => weak(t.model)) && trials.some(t => !weak(t.model)) &&
      [...models].every(model => new Set(trials.filter(t => t.model === model).map(t => t.task)).size === data.coverage)
    return save({ ...next, state: passed ? 'confirmed' : 'checking', trials, metrics: data,
      confirmations: [...row.confirmations, ...trials.map(t => t.run)] }, reply)
  })

  app.get(root + '/admin', { preHandler: moderator }, async (_req, reply) => {
    const rows = await reviews()
    const groups = new Map<string, Skill[]>()
    for (const row of rows) {
      if (!row.aggregates || !allowed(row.tenant) || row.state === 'rejected') continue
      const { goal, input, output } = row.method
      const key = [goal, input, output].join(' ')
      groups.set(key, [...(groups.get(key) ?? []), row])
    }
    const publishedTasks = new Set(rows.filter(r => r.state === 'published')
      .map(({ method }) => [method.goal, method.input, method.output].join(' ')))
    const suggestions = []
    const errors = []
    const expensiveStages = []
    for (const [task, group] of groups) {
      const owners = new Set(group.map(row => row.owner)).size
      if (owners >= 2 && !publishedTasks.has(task)) suggestions.push({ task, owners, state: 'observation' })
      const failures = group.flatMap(row => row.trials).filter(t => !t.passed).length
      if (failures) errors.push({ task, failures })
      const costs = group.flatMap(row => row.trials).filter(t => t.cost != null)
      const best = new Map<string, number>()
      for (const trial of costs) {
        if (trial.passed) best.set(trial.task, Math.min(best.get(trial.task) ?? Infinity, trial.cost!))
      }
      for (const { cost, model, task: example } of costs) {
        expensiveStages.push({ task, model, costUsd: cost!, potentialSavingsUsd: Math.max(0, cost! - (best.get(example) ?? cost!)) })
      }
    }
    return reply.header('Cache-Control', 'private, no-store').send({
      queue: rows.filter(row => (!row.cube || row.state === 'checking') && ['checking', 'confirmed', 'stale'].includes(row.state)).map(revision),
      suggestions, errors: errors.sort((a, b) => b.failures - a.failures),
      expensiveStages: expensiveStages.sort((a, b) => b.costUsd - a.costUsd)
    })
  })

  app.get(root + '/library', async (req, reply) => {
    const rows = allowed(tenant(req)) ? await library() : []
    return reply.header('Cache-Control', 'private, no-store').send({ items: rows.map(publicSkill) })
  })

  app.post(root + '/recommendations', async (req, reply) => {
    const query = z.object({ goal: z.enum(terms.goal), input: z.enum(terms.input), output: z.enum(terms.output),
      tools: z.array(z.enum(terms.tools)).max(5), conditions: z.array(z.enum(terms.conditions)).max(8) }).strict()
    const parsed = query.safeParse(req.body)
    if (!parsed.success) return invalid(reply)
    const rows = allowed(tenant(req)) ? await library() : []
    return recommendStudioSkills(parsed.data, rows)
  })
}
