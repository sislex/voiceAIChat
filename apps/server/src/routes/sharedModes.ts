import { blockOrderIssues, DEFAULT_BLOCK_ORDER, type BlockOrder } from '@voicechat/shared'
import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { uid } from '@sislexa/identity/server/users/auth'
import {
  DEFAULT_SHARED_MODE_OPTIONS, SHARED_MODE_ID_PREFIX, SHARED_MODE_LIMIT, parseSharedModeInput, sharedModeAvailable,
  sharedModeEditable, sharedModeSummary, type SharedMode
} from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { sharedModeViewer } from '../sharedModes/access.js'

/**
 * Shared modes. Any user creates modes and shares them with users or projects; the owner or a
 * system administrator edits them. Only administrators create operator modes, because an operator
 * mode hands out operator tools.
 */
export function registerSharedModeRoutes(app: FastifyInstance, db: VoiceChatDb): void {
  function editableMode(mode: SharedMode, viewerId: string) {
    const { blockOrder: _order, orderRevision: _revision, orderHistory: _history, ...rest } = mode
    return mode.createdBy === viewerId ? { ...mode, editable: true } : { ...rest, editable: true }
  }
  const path = '/api/shared-modes/:id/block-order'
  for (const [method, suffix] of [['GET', ''], ['GET', '/history'], ['PUT', ''], ['POST', '/rollback']] as const) {
    app.route<{ Params: { id: string }; Body: { version?: number; blockOrder?: unknown; orderRevision?: string } }>({
      method, url: path + suffix,
      async handler(req, reply) {
        const viewer = await sharedModeViewer(db, uid(req))
        const mode = await db.settings.getSharedMode(req.params.id)
        if (!viewer.active || !mode || mode.createdBy !== viewer.userId) return reply.code(404).send({ error: 'not found' })
        const head = mode.orderHistory?.at(-1) ?? { blockOrder: mode.blockOrder ?? null,
          orderRevision: mode.orderRevision ?? 'legacy', at: mode.updatedAt }
        const history = mode.orderHistory ?? [head]
        if (method === 'GET') return suffix ? { version: mode.version, history }
          : { version: mode.version, ...head, defaultOrder: DEFAULT_BLOCK_ORDER }
        if (req.body?.version !== mode.version) return reply.code(409).send({ error: 'version_conflict' })
        const previous = req.body.orderRevision === undefined ? history.at(-2)
          : history.find(entry => entry.orderRevision === req.body.orderRevision)
        if (suffix && !previous) return reply.code(404).send({ error: 'revision_not_found' })
        const value = suffix ? previous!.blockOrder : req.body.blockOrder
        const issues = suffix && value === null ? [] : blockOrderIssues(value)
        if (issues.length) return reply.code(422).send({ error: 'invalid_block_order', issues })
        const entry = { blockOrder: value as BlockOrder | null, orderRevision: randomUUID(), at: Date.now() }
        const next = { ...mode, version: mode.version + 1, updatedAt: entry.at, blockOrder: entry.blockOrder ?? undefined,
          orderRevision: entry.orderRevision, orderHistory: [...history, entry] }
        if (!await db.settings.saveSharedMode(next, mode.version, viewer.userId)) return reply.code(409).send({ error: 'version_conflict' })
        return { version: next.version, ...entry }
      }
    })
  }

  app.get('/api/shared-modes', async (req) => {
    const viewer = await sharedModeViewer(db, uid(req))
    const modes = (await db.settings.listSharedModes()).filter(mode => !mode.archived && sharedModeAvailable(mode, viewer))
    return {
      modes: modes.map(mode => sharedModeEditable(mode, viewer)
        ? editableMode(mode, viewer.userId)
        : { ...sharedModeSummary(mode, viewer), instructions: mode.instructions, disabled: mode.disabled })
    }
  })

  app.post<{ Body: unknown }>('/api/shared-modes', async (req, reply) => {
    const viewer = await sharedModeViewer(db, uid(req))
    if (!viewer.active) return reply.code(403).send({ error: 'Учётная запись недоступна' })
    const parsed = parseSharedModeInput(req.body)
    if (!parsed.ok) return reply.code(400).send({ error: parsed.error })
    if (parsed.value.assistantMode === 'operator' && !viewer.systemAdmin) return reply.code(403).send({ error: 'Мод оператора создаёт администратор' })
    if (await db.settings.countSharedModes(viewer.userId) >= SHARED_MODE_LIMIT) return reply.code(409).send({ error: `Не больше ${SHARED_MODE_LIMIT} модов на пользователя` })
    const now = Date.now()
    const { version: _version, options, ...input } = parsed.value
    const mode: SharedMode = {
      id: SHARED_MODE_ID_PREFIX + randomUUID(), description: '', disabled: [], model: '', instructions: '', grants: [], ...input,
      options: { ...DEFAULT_SHARED_MODE_OPTIONS, ...options }, version: 1, createdBy: viewer.userId, createdAt: now, updatedAt: now
    }
    if (!await db.settings.saveSharedMode(mode, null)) return reply.code(409).send({ error: 'Мод с таким id уже есть' })
    return reply.code(201).send({ mode: { ...mode, editable: true } })
  })

  app.put<{ Params: { id: string }; Body: unknown }>('/api/shared-modes/:id', async (req, reply) => {
    const viewer = await sharedModeViewer(db, uid(req))
    const current = await db.settings.getSharedMode(req.params.id)
    if (!current || !viewer.active) return reply.code(404).send({ error: 'not found' })
    if (!sharedModeEditable(current, viewer)) return reply.code(403).send({ error: 'Мод может менять только его автор' })
    const parsed = parseSharedModeInput(req.body)
    if (!parsed.ok) return reply.code(400).send({ error: parsed.error })
    if (parsed.value.version !== current.version) return reply.code(409).send({ error: 'Мод изменён. Откройте актуальную версию.' })
    if (parsed.value.assistantMode === 'operator' && !viewer.systemAdmin) return reply.code(403).send({ error: 'Мод оператора создаёт администратор' })
    if (current.builtin && parsed.value.assistantMode !== current.assistantMode) return reply.code(400).send({ error: 'Базовый режим встроенного мода не меняется' })
    const { version: _version, options, ...input } = parsed.value
    const mode: SharedMode = {
      ...current, description: '', disabled: [], model: '', instructions: '', grants: [], ...input,
      options: { ...current.options, ...options }, version: current.version + 1, updatedAt: Date.now()
    }
    if (!await db.settings.saveSharedMode(mode, current.version, viewer.userId)) return reply.code(409).send({ error: 'Мод изменён. Откройте актуальную версию.' })
    return { mode: editableMode(mode, viewer.userId) }
  })

  app.delete<{ Params: { id: string } }>('/api/shared-modes/:id', async (req, reply) => {
    const viewer = await sharedModeViewer(db, uid(req))
    const current = await db.settings.getSharedMode(req.params.id)
    if (!current || !viewer.active) return reply.code(404).send({ error: 'not found' })
    if (current.builtin) return reply.code(400).send({ error: 'Встроенный мод не удаляется' })
    if (!sharedModeEditable(current, viewer)) return reply.code(403).send({ error: 'Мод может удалить только его автор' })
    await db.settings.deleteSharedMode(current.id)
    return reply.code(204).send()
  })
}
