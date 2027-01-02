import { z } from 'zod'
import { allowsRemoteScreen } from '@voicechat/shared'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { AgentRecord } from '../db/repos/machines.js'
import type { VoiceChatDb } from '../db/database.js'
import type { MachinesService } from '../machines/service.js'

export const machine = z.string().trim().min(1).max(200).optional()
  .describe('Computer name. Omit for the selected or only computer. Use * only on explicit request for all computers, then report each result.')
export const machineListInput = { machine }
export type Ports = { db: VoiceChatDb; registry: MachinesService; batchAgentId?: string }
type Scope = { userId: string; conversationId: string }
const label = { camera: 'камере', screen: 'просмотру экрана', microphone: 'микрофону', speaker: 'динамикам', control: 'управлению мышью и клавиатурой' } as const
type Sense = keyof typeof label

function grants(agent: AgentRecord, userId: string) {
  const own = agent.userId === userId
  const screen = agent.policy.remoteScreen ?? 'off'
  const media = agent.policy.remoteMedia
  return {
    camera: own && !!media?.camera, microphone: own && !!media?.microphone,
    screen: own && allowsRemoteScreen(screen, 'screen.capture'),
    control: own && allowsRemoteScreen(screen, 'screen.input'), speaker: own && !!media?.speaker
  }
}

async function inventory({ db }: Ports, { userId, conversationId }: Scope) {
  const user = await db.identity.getUser(userId)
  if (!user || user.blocked) throw new Error('forbidden')
  const chat = await db.chat.computerContext(userId, conversationId)
  if (!chat) throw new Error('forbidden')
  const agents = await db.machines.listUsableAgents(userId, chat.project_id)
  return { agents, selected: chat.computer_agent_id }
}

function choose(agents: AgentRecord[], selected: string | null, name?: string) {
  if (!agents.length) throw new Error('Компьютер не подключён. Пользователю нужно установить агент Sislexa и подключить свой компьютер.')
  const exact = name ? agents.filter(a => a.name.trim() === name) : []
  const matches = exact.length ? exact : name ? agents.filter(a => a.name.trim().toLowerCase() === name.toLowerCase())
    : selected ? agents.filter(a => a.id === selected) : agents
  const names = agents.map(a => a.name).join(', ')
  if (!matches.length) throw new Error((name ? 'Нет такого компьютера.' : 'Выбранный компьютер больше недоступен.') + ' Уточни выбор: ' + names)
  if (matches.length > 1) throw new Error(name ? 'Несколько компьютеров с таким именем. Переименуйте один из них.'
    : 'Подключено несколько компьютеров: ' + names + '. Спроси пользователя, какой нужен, и передай имя в machine.')
  return matches[0]
}

async function remember({ db }: Ports, scope: Scope, agent: AgentRecord, selected: string | null) {
  if (agent.id !== selected) await db.chat.selectComputer(scope.userId, scope.conversationId, agent.id)
}

export async function listComputers(ports: Ports, scope: Scope, name?: string) {
  let { agents, selected } = await inventory(ports, scope)
  if (name || (!selected && agents.length === 1)) {
    const agent = choose(agents, selected, name)
    await remember(ports, scope, agent, selected)
    selected = agent.id
  }
  return agents.map(agent => ({
    name: agent.name, os: ports.registry.platformOf(agent.id) ?? 'unknown',
    online: ports.registry.isOnline(agent.id), lastSeen: agent.lastSeen,
    selected: selected === agent.id, permissions: grants(agent, scope.userId)
  }))
}

export type CameraRequest = { text: string; selected: string | null }

export async function machineWith(ports: Ports, scope: Scope, sense: Sense, name?: string, recording?: CameraRequest) {
  const { agents, selected } = await inventory(ports, scope)
  // machine_list may have changed the selection since this request arrived.
  const selection = recording ? recording.selected : selected
  const ready = (a: AgentRecord) => ports.registry.isOnline(a.id) && grants(a, scope.userId)[sense]
  // Nothing named or chosen yet: the only computer able to do this is the obvious one.
  const suitable = recording || name || ports.batchAgentId || selected ? [] : agents.filter(ready)
  const agent = suitable.length === 1 ? suitable[0] : choose(agents, ports.batchAgentId ?? selection, name)
  if (recording && name && agents.length > 1 && agent.id !== selection) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const mentioned = new RegExp('(?:^|[^\\p{L}\\p{N}_])(' + escaped + ')(?=$|[^\\p{L}\\p{N}_])', 'iu').exec(recording.text)
    if (!mentioned || choose(agents, null, mentioned[1]).id !== agent.id) {
      throw new Error('Спроси пользователя, какой компьютер использовать для записи.')
    }
  }
  if (!ports.batchAgentId) await remember(ports, scope, agent, selected)
  if (!ports.registry.isOnline(agent.id)) throw new Error(`Компьютер «${agent.name}» сейчас не на связи. Проверьте, что он включён и агент Sislexa запущен.`)
  if (!grants(agent, scope.userId)[sense]) {
    const advice = agent.userId === scope.userId ? 'Владелец включает его в настройках подключённого компьютера.'
      : 'Доступ проекта не даёт прав на устройства и экран чужого компьютера.'
    throw new Error(`Доступ к ${label[sense]} выключен (${agent.name}). ${advice}`)
  }
  return agent
}

const note = (text: string) => ({ type: 'text' as const, text })
const failure = (error: unknown) => ({ content: [note(error instanceof Error ? error.message : 'Не удалось выполнить действие.')], isError: true })

/** Pin each step to an ID, rechecking access on use. Never change selection during a batch. */
export async function runComputers<T extends Ports>(ports: T, scope: Scope, name: string | undefined,
  live: () => boolean, action: (target: T, machine?: string) => Promise<CallToolResult>): Promise<CallToolResult> {
  const stopped = failure(new Error('Контекст хода недоступен.'))
  if (!live()) return stopped
  try {
    if (name !== '*') return await action(ports, name)
    const { agents } = await inventory(ports, scope)
    if (!agents.length) return failure(new Error('Компьютер не подключён.'))
    const content: CallToolResult['content'] = []
    let successes = 0
    for (const agent of agents) {
      if (!live()) return stopped
      const result = await action({ ...ports, batchAgentId: agent.id }).catch(failure)
      if (!live()) return stopped
      if (!result.isError) successes++
      content.push(note(`«${agent.name}» — ${result.isError ? 'ошибка' : 'выполнено'}`), ...result.content)
    }
    return { content, isError: successes === 0 }
  } catch (error) { return failure(error) }
}
