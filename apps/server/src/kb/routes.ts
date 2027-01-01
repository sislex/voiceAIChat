import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { REST, isKbScope, type KbDocument, type KbDocumentKind, type KbScope, type KbUsageReport } from '@voicechat/shared'
import { PUBLIC_KB_VIEW } from './types.js'
import type { KnowledgeBaseService } from './types.js'
import type { VoiceChatDb } from '../db/database.js'
import { uid } from "@sislexa/identity/server/users/auth"
import { kbViewOfRequest, kbWriteDenial } from './access.js'
import type { KbResearchManager } from './research.js'
import { kbQuality } from './quality.js'

/** Телеметрия БЗ по чату; проектный агрегат живёт рядом с /board (routes/projects.ts). */
export interface KbUsageRoutesDeps {
  db: VoiceChatDb
  /** Инструменты mcp__kb__* включены администратором (config.kbToolEnabled). */
  toolEnabled: boolean
  reconcileModules?: () => Promise<import('@voicechat/shared').KbModule[]>
}

/**
 * Флаги конфигурации для отчёта: БД про них не знает, а панель обязана отличать
 * «обращений не было» от «БЗ выключена/недоступна».
 */
export async function kbUsageFlags(kb: KnowledgeBaseService, toolEnabled: boolean): Promise<{ available: boolean; toolEnabled: boolean }> {
  const available = await (async () => {
    try {
      return (await kb.status()).available
    } catch {
      return false
    }
  })()
  return { available: await available, toolEnabled: await (toolEnabled && available) }
}

/** Гейт проекта: чужой (или несуществующий) проект — 403, а не пустая выдача. */
async function projectDenied(db: VoiceChatDb, req: FastifyRequest, projectId: string | undefined): Promise<boolean> {
  return !!projectId && !await db.projects.getProject(uid(req), projectId)
}

export function registerKbRoutes(app: FastifyInstance, kb: KnowledgeBaseService, usage?: KbUsageRoutesDeps): void {
  const db = usage?.db
  const forbidden = (reply: FastifyReply): FastifyReply => reply.code(403).send({ error: 'нет доступа к знаниям этого проекта' })
  app.get(REST.kbStatus, async () => kb.status())
  app.get(REST.kbModules, async () => kb.modules?.() ?? [])
  app.post(REST.kbModulesReconcile, async (req, reply) => {
    if ((req.user as { role?: string } | undefined)?.role !== 'admin') return reply.code(403).send({ error: 'admin required' })
    if (!usage?.reconcileModules) return reply.code(503).send({ error: 'kb_modules_unavailable' })
    try { return await usage.reconcileModules() }
    catch { return reply.code(500).send({ error: 'KB module reconciliation failed' }) }
  })
  if (db) app.get<{ Querystring: { days?: string } }>(REST.adminKbQuality, async (req, reply) => {
    if ((req.user as { role?: string } | undefined)?.role !== 'admin') return reply.code(403).send({ error: 'admin required' })
    reply.header('cache-control', 'no-store')
    const days = Math.min(30, Math.max(1, Math.trunc(Number(req.query.days)) || 14)), limit = 20_000
    const to = Date.now(), from = to - days * 86_400_000
    const rows = await db.kb.kbQualityRows(from, limit)
    return kbQuality(rows, from, to, rows.length === limit)
  })
  app.post<{ Params: { id: string } }>('/api/kb/modules/:id/refresh', async (req, reply) => {
    if ((req.user as { role?: string } | undefined)?.role !== 'admin') return reply.code(403).send({ error: 'admin required' })
    const result = await kb.refreshModule?.(req.params.id)
    return result ?? reply.code(404).send({ error: 'KB module not found' })
  })

  app.get<{ Querystring: { scope?: string; projectId?: string; module?: string } }>(REST.kbTopics, async (req, reply) => {
    if (!db) return kb.topics({ ...PUBLIC_KB_VIEW, module: req.query.module })
    if (await projectDenied(db, req, req.query.projectId)) return forbidden(reply)
    return kb.topics({ ...await kbViewOfRequest(db, req, req.query), module: req.query.module })
  })

  app.get<{ Querystring: { q?: string; kind?: string; tags?: string; limit?: string; scope?: string; projectId?: string; module?: string } }>(REST.kbSearch, async (req, reply) => {
    const request = {
      query: req.query.q ?? '',
      module: req.query.module,
      kinds: req.query.kind ? (req.query.kind.split(',') as KbDocumentKind[]) : undefined,
      tags: req.query.tags ? req.query.tags.split(',') : undefined,
      limit: Number(req.query.limit) || undefined,
      ...(isKbScope(req.query.scope) ? { scope: req.query.scope } : {}),
      ...(req.query.projectId ? { projectId: req.query.projectId } : {})
    }
    if (!db) return kb.search(request)
    if (await projectDenied(db, req, req.query.projectId)) return forbidden(reply)
    return kb.search(request, await kbViewOfRequest(db, req, req.query))
  })

  app.get<{ Querystring: { q?: string; budget?: string; projectId?: string; module?: string } }>(REST.kbContext, async (req, reply) => {
    const budget = Number(req.query.budget) || undefined
    if (!db) return kb.context(req.query.q ?? '', budget, { ...PUBLIC_KB_VIEW, module: req.query.module })
    if (await projectDenied(db, req, req.query.projectId)) return forbidden(reply)
    return kb.context(req.query.q ?? '', budget, { ...await kbViewOfRequest(db, req, req.query), module: req.query.module })
  })

  // Документ: чужая проектная/персональная статья неотличима от отсутствующей.
  app.get<{ Params: { id: string } }>('/api/kb/documents/:id', async (req, reply) => {
    const found = await (db ? kb.document(req.params.id, await kbViewOfRequest(db, req)) : kb.document(req.params.id))
    return found ?? reply.code(404).send({ error: 'KB document not found' })
  })

  if (!db) return

  // --- Запись статей (персональные и проектные) --------------------------

  app.post<{ Body: { id?: string; scope?: string; projectId?: string | null; title?: string; body?: string; kind?: KbDocumentKind; tags?: string[]; areas?: string[] } }>(
    REST.kbDocuments,
    async (req, reply): Promise<KbDocument | FastifyReply> => {
      const b = req.body ?? {}
      const scope: KbScope = isKbScope(b.scope) ? b.scope : 'user'
      const title = (b.title ?? '').trim()
      if (!title) return reply.code(400).send({ error: 'title required' })
      const user = req.user as { name: string; role: string }
      const denial = await kbWriteDenial(db, user, { scope, projectId: b.projectId ?? null })
      if (denial) return reply.code(403).send({ error: denial })
      // Правка существующей статьи проверяется по её собственной принадлежности:
      // подменить scope/projectId в теле и переписать чужую статью нельзя.
      if (b.id) {
        const existing = await db.kb.kbDocumentById(b.id)
        if (!existing) return reply.code(404).send({ error: 'KB document not found' })
        const own = await kbWriteDenial(db, user, { scope: existing.scope, projectId: existing.projectId })
        if (await (own || (existing.scope === 'user' && existing.ownerId !== user.name))) return reply.code(403).send({ error: own ?? 'чужая статья' })
      }
      const saved = await db.kb.saveKbDocument({
        id: b.id ?? null,
        scope,
        ownerId: scope === 'user' ? user.name : null,
        projectId: scope === 'project' ? b.projectId ?? null : null,
        title,
        body: b.body ?? '',
        kind: b.kind,
        tags: b.tags,
        areas: b.areas,
        createdBy: user.name
      })
      return (await kb.document(saved.id, await kbViewOfRequest(db, req))) as KbDocument
    }
  )

  app.delete<{ Params: { id: string } }>('/api/kb/documents/:id', async (req, reply) => {
    const user = req.user as { name: string; role: string }
    const existing = await db.kb.kbDocumentById(req.params.id)
    if (!existing) return reply.code(404).send({ error: 'KB document not found' })
    const denial = await kbWriteDenial(db, user, { scope: existing.scope, projectId: existing.projectId })
    if (await (denial || (existing.scope === 'user' && existing.ownerId !== user.name))) return reply.code(403).send({ error: denial ?? 'чужая статья' })
    await db.kb.deleteKbDocument(req.params.id)
    return { ok: true }
  })

  if (!usage) return
  // Снапшот телеметрии чата: чужой чат → 404 (изоляция начинается с getConversation).
  app.get<{ Params: { id: string }; Querystring: { limit?: string } }>('/api/conversations/:id/kb-usage', async (req, reply) => {
    const report = await usage.db.kb.kbUsageReport(uid(req), req.params.id, Number(req.query.limit) || undefined)
    if (!report) return reply.code(404).send({ error: 'conversation not found' })
    return { ...report, ...(await kbUsageFlags(kb, usage.toolEnabled)) } satisfies KbUsageReport
  })

  // Граница берётся из успешно показанного снапшота. Более новое конкурентное
  // событие имеет больший seq и останется непросмотренным.
  app.post<{ Params: { id: string }; Body: { lastSeq?: number } }>('/api/conversations/:id/kb-usage/viewed', async (req, reply) => {
    const lastSeq = req.body?.lastSeq
    if (!Number.isSafeInteger(lastSeq) || (lastSeq ?? -1) < 0) return reply.code(400).send({ error: 'lastSeq must be a non-negative integer' })
    const result = await usage.db.kb.markKbUsageViewed(uid(req), req.params.id, lastSeq!)
    if (!result) return reply.code(404).send({ error: 'conversation not found' })
    return result
  })
}

/**
 * «Исследовать проект»: запуск сверки статей с кодом и состояние прогона.
 * Гейт — членство в проекте (тот же db.projects.getProject, что и у остальных знаний).
 */
export function registerKbResearchRoutes(app: FastifyInstance, db: VoiceChatDb, research: KbResearchManager | undefined): void {
  app.post<{ Params: { id: string }; Body: { sinceSha?: string } }>('/api/projects/:id/kb/research', {
    onRequest: async (_req, reply) => {
      if (!research) return reply.code(503).send({ error: 'auxiliary_model_disabled', message: 'Исследование проекта недоступно в режиме текстового чата.' })
    }
  }, async (req, reply) => {
    const project = await db.projects.getProject(uid(req), req.params.id)
    if (!project) return reply.code(403).send({ error: 'нет доступа к знаниям этого проекта' })
    try {
      // `sinceSha` — режим «по изменениям с коммита <sha>»: ручной фолбэк шага
      // CI-рана «Актуализировать базу знаний» (общий промпт, kb/codeUpdate.ts).
      return research!.start(uid(req), project, { sinceSha: req.body?.sinceSha })
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  app.get<{ Params: { id: string } }>('/api/projects/:id/kb/research', async (req, reply) => {
    const project = await db.projects.getProject(uid(req), req.params.id)
    if (!project) return reply.code(403).send({ error: 'нет доступа к знаниям этого проекта' })
    return research?.get(req.params.id) ?? null
  })
}
