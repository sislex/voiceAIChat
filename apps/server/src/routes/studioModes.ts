import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { uid } from '@sislexa/identity/server/users/auth'
import {
  CONVERSATION_ASSISTANT_MODES, DEFAULT_SHARED_MODE_OPTIONS, SHARED_MODE_ID_PREFIX, SHARED_MODE_LIMIT,
  SISLEXA_OPERATOR_MODE_ID, STUDIO_MODES, type SharedMode, type StudioModeCard,
  type StudioModeCompatibility, type StudioModeEvidence
} from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { sharedModeViewer } from '../sharedModes/access.js'
import { comparisonDependencies, comparisonHash, confirmComparison, modeSnapshot, pin, selectMode } from '../studio/modeCompatibility.js'
import { modeEnvironment } from '../studio/modeEnvironment.js'
import { loadBuiltins } from '../prompt/builtinItems.js'
import { turnMode } from '../prompt/capabilitySource.js'

const version = z.number().int().positive()
const copy = z.object({ version, name: z.string().trim().min(1).max(60) }).strict()
const archive = z.object({ version, archived: z.boolean() }).strict()
const id = z.string().min(1).max(128)
const confirmation = z.object({
  revision: z.number().int().nonnegative(),
  experimentId: id, mainVariantId: id, adaptationVariantId: id,
  restrictions: z.array(z.string().trim().min(1).max(300)).max(20).default([]),
  rule: z.object({ enabled: z.boolean().default(false), contains: z.string().trim().min(1).max(200).optional(),
    requireMachine: z.boolean().optional() }).strict().default({ enabled: false })
}).strict()
const preview = z.object({ model: id, text: z.string().max(20000), machine: z.boolean() }).strict()

type Viewer = Awaited<ReturnType<typeof sharedModeViewer>>
type Params = { Params: { id: string } }
type Policy = { revision: number; adaptations: StudioModeEvidence[] }
const missing = { error: 'not_found' }
const conflict = { error: 'version_conflict' }

function card(mode: SharedMode): StudioModeCard {
  const personal = !mode.builtin
  return { mode, scope: personal ? 'mine' : 'system',
    permissions: { copy: !mode.archived, edit: personal && !mode.archived, archive: personal } }
}

async function systemModes(db: VoiceChatDb, viewer: Viewer) {
  const modes: SharedMode[] = CONVERSATION_ASSISTANT_MODES.filter(entry => entry.id !== 'operator').map(entry => ({
    id: entry.id, name: entry.label, description: entry.description, assistantMode: entry.id,
    instructions: '', model: '', disabled: [], grants: [], options: DEFAULT_SHARED_MODE_OPTIONS,
    createdBy: 'system', builtin: true, version: 1, createdAt: 0, updatedAt: 0
  }))
  if (viewer.systemAdmin) {
    const operator = await db.settings.getSharedMode(SISLEXA_OPERATOR_MODE_ID)
    if (operator) {
      const resolved = turnMode({ id: '', assistantMode: 'operator' }, operator, await loadBuiltins(db))
      modes.push({ ...operator, grants: [], orderHistory: undefined, capabilities: resolved?.capabilities })
    }
  }
  return modes
}

async function owned(db: VoiceChatDb, viewer: Viewer, modeId?: string) {
  if (!viewer.active) return []
  return (await db.settings.personalModes(viewer.userId, modeId))
    .filter(mode => mode.assistantMode !== 'operator' || viewer.systemAdmin)
}

async function policy(db: VoiceChatDb, main: SharedMode) {
  const key = 'studio.compatibility.' + Buffer.from(JSON.stringify([main.createdBy, main.id])).toString('hex')
  const raw = await db.settings.getAppConfig(key)
  const value: Policy = raw ? JSON.parse(raw) : { revision: 0, adaptations: [] }
  return { key, raw, value }
}

async function comparisonCurrent(db: VoiceChatDb, userId: string, row: StudioModeEvidence) {
  const experiment = await db.chat.getLabExperiment(userId, row.experimentId)
  if (!experiment) return false
  return row.comparisonHash === comparisonHash(experiment, await db.chat.listLabRuns(experiment.id), row.runIds)
}

export function registerStudioModeRoutes(app: FastifyInstance, db: VoiceChatDb) {
  const path = STUDIO_MODES + '/:id'
  app.get(STUDIO_MODES, async (req, reply) => {
    const viewer = await sharedModeViewer(db, uid(req))
    if (!viewer.active) return reply.code(404).send(missing)
    const personal = await owned(db, viewer)
    return { mine: personal.filter(m => !m.archived).map(card), archived: personal.filter(m => m.archived).map(card),
      system: (await systemModes(db, viewer)).map(card) }
  })

  app.post<Params>(path + '/copy', async (req, reply) => {
    const viewer = await sharedModeViewer(db, uid(req))
    if (!viewer.active) return reply.code(404).send(missing)
    const source = (await owned(db, viewer, req.params.id))[0] ??
      (await systemModes(db, viewer)).find(mode => mode.id === req.params.id)
    if (!source || source.archived) return reply.code(404).send(missing)
    const parsed = copy.safeParse(req.body)
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_copy' })
    if (parsed.data.version !== source.version) return reply.code(409).send(conflict)
    if (await db.settings.countSharedModes(viewer.userId) >= SHARED_MODE_LIMIT)
      return reply.code(409).send({ error: 'mode_limit' })
    const now = Date.now()
    const { assistantMode, description, instructions, disabled, capabilities, options, blockOrder, model } = source
    const mode: SharedMode = { id: SHARED_MODE_ID_PREFIX + randomUUID(), version: 1, name: parsed.data.name,
      assistantMode, description, instructions, disabled, capabilities, options, blockOrder, model,
      grants: [], parent: pin(source), createdBy: viewer.userId, createdAt: now, updatedAt: now }
    if (!await db.settings.saveSharedMode(mode, null)) return reply.code(409).send(conflict)
    return reply.code(201).send(card(mode))
  })

  app.put<Params>(path + '/archive', async (req, reply) => {
    const viewer = await sharedModeViewer(db, uid(req))
    const [mode] = await owned(db, viewer, req.params.id)
    if (!mode) return reply.code(404).send(missing)
    const parsed = archive.safeParse(req.body)
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_archive' })
    const next = { ...mode, archived: parsed.data.archived, version: mode.version + 1, updatedAt: Date.now() }
    if (parsed.data.version !== mode.version || !await db.settings.saveSharedMode(next, mode.version))
      return reply.code(409).send(conflict)
    return card(next)
  })

  app.put<Params>(path + '/compatibility', async (req, reply) => {
    const viewer = await sharedModeViewer(db, uid(req))
    const [main] = await owned(db, viewer, req.params.id)
    if (!main || main.archived) return reply.code(404).send(missing)
    const parsed = confirmation.safeParse(req.body)
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_confirmation' })
    const input = parsed.data
    const experiment = await db.chat.getLabExperiment(viewer.userId, input.experimentId)
    if (!experiment) return reply.code(404).send(missing)
    const target = experiment.spec.variants.find(v => v.id === input.adaptationVariantId)?.sharedModeId
    if (!target) return reply.code(422).send({ error: 'unverified' })
    const [adaptation] = await owned(db, viewer, target)
    if (!adaptation || adaptation.archived) return reply.code(404).send(missing)
    const { key, raw, value } = await policy(db, main)
    if (value.revision !== input.revision) return reply.code(409).send(conflict)
    const evidence = confirmComparison(input, experiment, await db.chat.listLabRuns(experiment.id),
      main, adaptation, await modeEnvironment(db, viewer.userId))
    if (!evidence) return reply.code(422).send({ error: 'unverified' })
    const adaptations = value.adaptations.filter(row => row.model !== evidence.model)
    adaptations.push(evidence)
    const next = { revision: value.revision + 1, adaptations }
    if (!await db.settings.saveModeCompatibility(key, raw, JSON.stringify(next))) return reply.code(409).send(conflict)
    return { revision: next.revision, evidence }
  })

  for (const method of ['GET', 'POST'] as const) {
    app.route<Params>({ method, url: path + (method === 'GET' ? '/compatibility' : '/preview'),
      async handler(req, reply) {
        const viewer = await sharedModeViewer(db, uid(req))
        const modes = await owned(db, viewer)
        const main = modes.find(m => m.id === req.params.id && !m.archived)
        if (!main) return reply.code(404).send(missing)
        const { value } = await policy(db, main)
        const environment = await modeEnvironment(db, viewer.userId)
        const base = modeSnapshot(main, environment)
        const view: StudioModeCompatibility = { main: pin(main), revision: value.revision, adaptations: [] }
        for (const row of value.adaptations) {
          const candidate = modes.find(m => m.id === row.adaptation.id && !m.archived)
          const valid = candidate && main.version === row.main.version && candidate.version === row.adaptation.version &&
            isDeepStrictEqual(row.dependencies, comparisonDependencies(base, modeSnapshot(candidate, environment))) &&
            await comparisonCurrent(db, viewer.userId, row)
          view.adaptations.push({ ...row, status: valid ? 'verified' : 'stale' })
        }
        if (method === 'GET') return view
        const parsed = preview.safeParse(req.body)
        if (!parsed.success) return reply.code(400).send({ error: 'invalid_preview' })
        return selectMode(view, parsed.data)
      }
    })
  }
}
