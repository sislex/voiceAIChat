import { descriptionFor } from '../prompt/builtinItems.js'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { MACHINE_STAND_POLICY, STAND_ACTIONS, type MachineStand } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import type { OperatorDeps } from '../operator/operatorMcp.js'
import { standCommand } from './standAgent.js'

type Machines = NonNullable<OperatorDeps['machines']>
type Actor = { userId: string; projectId?: string | null; conversationId: string }
type Result = { error?: string; stands?: MachineStand[]; [key: string]: unknown }

export async function registerMachineStands(server: McpServer, db: VoiceChatDb, machines: Machines,
  actor: Actor, operator: boolean) {
  const { userId, conversationId } = actor
  const projectId = actor.projectId ?? ''
  const binding = () => db.chat.machineStand(userId, conversationId)
  const attached = !!await binding()
  const exec = async (machineId: string, request: Record<string, unknown>): Promise<Result> => {
    if (!await machines.canUse(userId, machineId, projectId)) return { error: 'machine_forbidden' }
    if (!machines.isOnline?.(machineId)) return { error: 'machine_offline' }
    const result = await machines.exec(machineId, standCommand(request),
      ['control', 'sync'].includes(String(request.op)) ? 300000 : 60000,
      { source: 'system', userId, conversationId })
    if (result.timedOut || result.exitCode !== 0) return { error: result.timedOut ? 'timeout' : 'stand_agent_failed' }
    return { ...JSON.parse(result.output), machineId }
  }
  async function discover(machine: string): Promise<Result & { machineId?: string }> {
    const candidates = await db.machines.listUserMachineAccess(userId)
    const exact = candidates.find(m => m.agentId === machine)
    const matches = exact ? [exact] : candidates.filter(m => m.name === machine)
    const allowed = []
    for (const m of matches) if (await machines.canUse(userId, m.agentId, projectId)) allowed.push(m)
    if (!allowed.length) return { error: 'machine_forbidden' }
    if (allowed.length > 1) return { error: 'ambiguous_machine', ids: allowed.map(m => m.agentId) }
    const machineId = allowed[0]!.agentId
    return { ...await exec(machineId, { op: 'list' }), machineId }
  }
  async function bound(op: string, args: Record<string, unknown> = {}) {
    const target = await binding()
    if (!target) return { error: 'stand_not_attached' }
    return exec(target.machineId, { ...args, op, stand: target.stand })
  }
  function tool<S extends z.ZodRawShape>(name: keyof typeof MACHINE_STAND_POLICY, description: string,
    inputSchema: S, handle: (args: z.infer<z.ZodObject<S>>) => Promise<Result>) {
    const variant = name === 'stand_sync_dev' || name === 'make_stands' ? '.attached' : ''
    server.registerTool(name, { description: descriptionFor(server, 'builtin.tool.kb.' + name + variant, description), inputSchema: inputSchema as z.ZodRawShape, annotations: { readOnlyHint: MACHINE_STAND_POLICY[name] === 'read' } },
      async (args) => {
        let data: Result
        try {
          data = await db.chat.conversationOwner(conversationId) === userId
            ? await handle(args as z.infer<z.ZodObject<S>>) : { error: 'conversation_forbidden' }
        } catch { data = { error: 'stand_agent_failed' } }
        return { content: [{ type: 'text' as const, text: JSON.stringify(data) }], isError: !!data.error }
      })
  }
  const machine = z.string().trim().min(1).max(200)
  tool('machine_stands', 'Стенды на доступной машине по имени или id: порты, работает ли Core и его версия с коммитом (coreVersion, coreCommit), рабочие копии.', { machine },
    ({ machine }) => discover(machine))
  tool('stand_attach', 'Подключить стенд к этой беседе по имени, папке или порту UI.',
    { machine, stand: z.union([machine, z.number().int()]) }, async ({ machine, stand }) => {
      const result = await discover(machine)
      if (result.error || !result.machineId) return result
      const matches = result.stands?.filter(s => [s.name, s.folder, String(s.uiPort)].includes(String(stand))) ?? []
      if (matches.length !== 1) return { error: matches.length ? 'ambiguous_stand' : 'stand_not_found' }
      const target = { machineId: result.machineId, stand: matches[0]!.name, folder: matches[0]!.folder }
      await db.chat.setMachineStand(userId, conversationId, target)
      return target
    })
  tool('stand_detach', 'Отвязать стенд от беседы.', {}, async () => {
    await db.chat.setMachineStand(userId, conversationId, null)
    return { detached: true }
  })
  tool('stand_conversations', 'Беседы подключённого стенда, включая Make. Поиск по id или названию.',
    { query: z.string().max(256).optional() }, args => bound('chat', args))
  tool('stand_conversation_read', 'Последние сообщения беседы подключённого стенда.',
    { id: machine }, args => bound('chat', args))
  tool('stand_control', 'Управление подключённым стендом или службой через run.sh.',
    { action: z.enum(STAND_ACTIONS), service: z.string().regex(/^[a-zA-Z0-9][\w.-]{0,80}$/).optional() },
    args => bound('control', args))
  if (!operator || attached) {
    tool('stand_sync_dev', 'Получить dev из origin и обновить чистые копии стенда только fast-forward. repository — путь или имя одной копии.',
      { repository: z.string().min(1).max(1024).optional() }, args => bound('sync', args))
    tool('make_stands', 'Папка и рабочие копии подключённого локального стенда Make.',
      { conversationId: z.string().optional(), git: z.boolean().optional() }, ({ git }) => bound('describe', { git }))
  }
  return attached
}
