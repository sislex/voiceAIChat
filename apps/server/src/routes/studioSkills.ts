import { studioConstraint } from './studioConstraint.js'
import { createHash, randomUUID } from 'node:crypto'
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify'
import { z } from 'zod'
import { uid } from '@sislexa/identity/server/users/auth'
import { studioSkillTerms as terms, type StudioLibrarySkill, type StudioSkillRevision,
  type StudioSkillModeration } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { recommendStudioSkills } from '../studio/routing.js'
import { analogues, contradictions, crossCheck, evidence, instructions, metrics, type Skill } from '../studio/skills.js'

const id = z.string().trim().min(1).max(128)
const version = z.number().int().positive().max(2147483646)
const method = z.object({
  goal: z.enum(terms.goal), input: z.enum(terms.input), output: z.enum(terms.output),
  algorithm: z.array(z.enum(terms.algorithm)).min(2).max(12),
  tools: z.array(z.enum(terms.tools)).max(5), conditions: z.array(z.enum(terms.conditions)).max(8)
}).strict().transform(m => ({ ...m, tools: [...new Set(m.tools)].sort(), conditions: [...new Set(m.conditions)].sort() }))
const proposal = z.object({ knowledgeId: id, version, method, experimentId: id.optional() }).strict()
const submission = z.object({ expectedVersion: version, text: z.string().max(1024), audience: z.literal('everyone'),
  consent: z.boolean(), materialRights: z.boolean(), aggregates: z.boolean() }).strict()
const action = z.object({ expectedVersion: version, reason: z.string().trim().min(1).max(512) }).strict()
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
const organizations = () => (process.env.VC_STUDIO_SKILL_TENANTS ?? '').split(',').map(s => s.trim()).filter(Boolean)
const allowed = (org: string) => organizations().includes(org)
const admin = (req: FastifyRequest) => req.user?.role === 'admin'
const weak = (model: string) => (process.env.VC_STUDIO_WEAK_MODELS ?? '').toLowerCase().split(',').map(s => s.trim()).includes(model)
type Params = { Params: { id: string } }

function publicSkill({ id, version, method, text, dependency }: Skill): StudioLibrarySkill {
  return { id, version, method, text, dependency }
}
function revision(row: Skill): StudioSkillRevision {
  const { state, decision, reason, createdAt, matches, confirmations, metrics } = row
  return { ...publicSkill(row), state, decision, reason, createdAt, matches, confirmations, metrics }
}

export function registerStudioSkills(app: FastifyInstance, db: VoiceChatDb, now = Date.now) {
  const root = '/api/studio/skills'
  const own = (req: FastifyRequest, key?: string) =>
    db.kb.studioSkills('private', [tenant(req)], uid(req), key, !!key)
  const reviews = (key?: string) =>
    db.kb.studioSkills('review', organizations(), null, key, !!key)
  const library = () =>
    db.kb.studioSkills('library', organizations(), null)
  async function save(row: Skill, reply: FastifyReply) {
    try {
      if (!await db.kb.appendStudioSkill(row)) return conflict(reply)
    } catch (error) {
      return studioConstraint(reply, error, 'skill')
    }
    return revision(row)
  }

  app.post(root + '/preview', async (req, reply) => {
    const input = method.safeParse(req.body)
    if (!input.success) return invalid(reply)
    return { text: instructions(input.data), audience: 'everyone', allowed: allowed(tenant(req)) }
  })

  app.post(root, async (req, reply) => {
    const input = proposal.safeParse(req.body)
    if (!input.success) return invalid(reply)
    const { knowledgeId, version, method, experimentId } = input.data
    const owner = uid(req)
    const source = (await db.kb.studioKnowledge(owner, null, knowledgeId))?.[0]
    if (!source || source.scope !== 'personal' || source.owner !== owner) return missing(reply)
    if (!source.enabled || source.version !== version) return conflict(reply)
    const text = instructions(method)
    const incoming = experimentId ? await evidence(db, owner, experimentId, text) : []
    if (!incoming) return missing(reply)
    if (experimentId && !incoming.length) return invalid(reply)
    const rows = await own(req)
    const matches = analogues(method, metrics(incoming), rows)
    const prior = rows.find(row => row.text === text && row.state !== 'rejected')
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
    return save(row, reply)
  })

  app.get(root + '/mine', async (req, reply) => {
    const rows = await own(req)
    const submissions = await db.kb.studioSkills('review', [tenant(req)], uid(req))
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

  app.post<Params>(root + '/:id/submit', async (req, reply) => {
    const input = submission.safeParse(req.body)
    if (!input.success) return invalid(reply)
    const [row] = await own(req, req.params.id)
    if (!row) return missing(reply)
    const { consent, materialRights, text, expectedVersion, aggregates } = input.data
    if (!consent || !materialRights || !allowed(row.tenant)) return reply.code(403).send({ error: 'permission_required' })
    if (row.version !== expectedVersion || row.text !== text || row.state !== 'candidate') return conflict(reply)
    for (const source of row.sources) {
      const current = (await db.kb.studioKnowledge(row.owner, null, source.knowledgeId))?.[0]
      if (!current || current.owner !== row.owner || current.scope !== 'personal') return missing(reply)
      if (!current.enabled || current.version !== source.version) return conflict(reply)
    }
    const data = aggregates ? row.metrics : metrics([])
    const matches = analogues(row.method, data, await library())
    const review: Skill = {
      id: createHash('sha256').update(row.id + ':' + row.version).digest('hex'),
      version: 1, kind: 'review', actor: row.owner, owner: row.owner, tenant: row.tenant,
      origin: { id: row.id, version: row.version }, method: row.method, text, dependency: row.dependency,
      createdAt: now(), decision: row.decision, state: 'checking', reason: 'manual_submission',
      confirmations: ['owner_reviewed', 'material_rights', 'everyone', 'organization_allowed'],
      sources: [], trials: [], excludedTasks: row.trials.map(t => t.task), matches, aggregates, metrics: data
    }
    return save(review, reply)
  })

  app.get<Params>(root + '/admin/:id/history', async (req, reply) => {
    if (!admin(req) || !allowed(tenant(req))) return missing(reply)
    const rows = await reviews(req.params.id)
    if (!rows.length) return missing(reply)
    return reply.header('Cache-Control', 'private, no-store').send({
      items: rows.map(row => ({ ...revision(row), moderator: row.version > 1 ? row.actor : null }))
    })
  })

  app.post<Params>(root + '/admin/:id', async (req, reply) => {
    if (!admin(req) || !allowed(tenant(req))) return missing(reply)
    const parsed = moderation.safeParse(req.body)
    if (!parsed.success) return invalid(reply)
    const input: StudioSkillModeration = parsed.data
    const history = await reviews(req.params.id)
    const [row] = history
    const actor = uid(req)
    if (!row || row.owner === actor) return missing(reply)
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

  app.get(root + '/admin', async (req, reply) => {
    if (!admin(req) || !allowed(tenant(req))) return missing(reply)
    const rows = await reviews()
    const groups = new Map<string, Skill[]>()
    for (const row of rows) {
      if (!row.aggregates || !allowed(row.tenant) || row.state === 'rejected') continue
      const { goal, input, output } = row.method
      const key = [goal, input, output].join(' ')
      groups.set(key, [...(groups.get(key) ?? []), row])
    }
    const suggestions = []
    const errors = []
    const expensiveStages = []
    for (const [task, group] of groups) {
      const owners = new Set(group.map(row => row.owner)).size
      if (owners >= 2) suggestions.push({ task, owners, state: 'observation' })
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
      queue: rows.filter(row => ['checking', 'confirmed', 'stale'].includes(row.state)).map(revision),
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
