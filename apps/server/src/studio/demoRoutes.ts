import type { FastifyInstance, FastifyRequest } from 'fastify'
import { uid } from '@sislexa/identity/server/users/auth'
import type { VoiceChatDb } from '../db/database.js'
import { repeatConfirmations } from './demo.js'
import { demoSkillPolicy } from './demoSkills.js'
import { chain, demoKey, repaired, type DemoState } from './demoKnowledge.js'
import { StudioFreshnessService, type RecheckOptions } from './freshness.js'
import type { DemoProjects } from './cartExecution.js'

export async function registerDemoRoutes(app: FastifyInstance, db: VoiceChatDb):
  Promise<RecheckOptions & { demoProjects: DemoProjects }> {
  const raw = await db.settings.getAppConfig(demoKey)
  if (!raw) throw Error('Missing native demo')
  const state: DemoState = JSON.parse(raw)
  const { tenant, projectId, second, taskId } = state
  demoSkillPolicy(tenant)
  const team = (req: FastifyRequest) => req.user?.account?.tenantId === tenant
  app.get('/api/projects', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    if (!team(req)) return []
    return (await db.projects.listProjects(uid(req), tenant, 'team'))
      .filter(p => p.id === projectId || p.id === second)
      .map(({ id, name }) => ({ id, name }))
  })
  app.register(async routes => {
    // Identity fills req.user in a preHandler, so the team check must not run earlier.
    routes.addHook('preHandler', async (req, reply) => {
      if (!team(req) || uid(req) !== 'admin') return reply.code(404).send()
      reply.header('Cache-Control', 'private, no-store')
    })
    routes.get('/api/studio/demo', async () => {
      const selected = async (id: string) => (await db.memory.selectMemory({
        userId: 'admin', projectId: id, taskId
      })).map(f => f.id)
      return { ...state, alpha: await selected(projectId), beta: await selected(second),
        doneAt: (await db.tasks.getTaskDetail('admin', projectId, taskId))?.doneAt,
        backup: JSON.parse(await db.settings.getAppConfig('studio.demo.backup') ?? 'null') }
    })
    routes.post('/api/studio/demo/alpha-access', {
      preHandler: async (req, reply) => {
        if (!await db.projects.isProjectOwner(uid(req), projectId)) return reply.code(403).send()
      }
    }, async (req, reply) => {
      const enabled = (req.body as { enabled?: unknown } | null)?.enabled
      if (typeof enabled !== 'boolean') return reply.code(400).send()
      if (enabled) await db.projects.addStudioDemoMember(uid(req), projectId, 'demo-moderator')
      else await db.projects.removeMember(uid(req), projectId, 'demo-moderator')
      return { projectId, enabled }
    })
    routes.post('/api/studio/demo/repeat', async () => repeatConfirmations(db, tenant))
    routes.post('/api/studio/demo/run', async () => {
      const executed: string[] = []
      const worker = new StudioFreshnessService(db, { dailyBudgetUsd: 1, include: id => chain.includes(id),
        async execute(target) {
          executed.push(target.itemId)
          const mode = await db.settings.getSharedMode(target.itemId)
          return { result: String(mode?.version) === target.revision ? 'passed' : 'failed', costUsd: 0 }
        } })
      await worker.run()
      return { executed, queue: await Promise.all(chain.map(id => worker.status(id))) }
    })
  })
  return { demoProjects: { tenant, ids: [projectId, second] }, dailyBudgetUsd: 1, async memoryCheck(target, _budget, fact) {
    const parent = await db.memory.get('admin', state.parent)
    const passed = fact?.id === state.archived && fact.derivedFromId === state.parent &&
      parent?.text === repaired && target.dependencies[0]?.hash === String(parent.revision)
    return { result: passed ? 'passed' : 'failed', costUsd: 0 }
  } }
}
