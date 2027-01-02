import { machineWith, machine, type Ports } from './chatComputers.js'
// Mouse and keyboard for an ordinary chat: a short series of steps on the user's own computer, then a fresh picture.
// The owner turns it on with `remoteScreen: control`; every step is journaled by executeScreen.
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { executeScreen } from '../agents/remoteScreen.js'
import { senseReasons, shootScreen, type LookScope } from './machineLook.js'

export const ACTS_PER_TURN = 60
const at = { x: z.number().int().min(0), y: z.number().int().min(0) }
const button = z.enum(['left', 'right', 'middle']).optional()
const step = z.discriminatedUnion('do', [
  z.object({ do: z.literal('click'), ...at, button, count: z.number().int().min(1).max(3).optional() }).strict(),
  z.object({ do: z.literal('move'), ...at }).strict(),
  z.object({ do: z.literal('drag'), ...at, toX: at.x, toY: at.y }).strict(),
  z.object({ do: z.literal('scroll'), ...at, dx: z.number().int().min(-100).max(100).optional(), dy: z.number().int().min(-100).max(100).optional() }).strict(),
  z.object({ do: z.literal('key'), key: z.string().min(1).max(128) }).strict(),
  z.object({ do: z.literal('text'), text: z.string().min(1).max(2000) }).strict(),
  z.object({ do: z.literal('wait'), ms: z.number().int().min(50).max(5000) }).strict()
])
export type MachineStep = z.infer<typeof step>
export const machineActInput = {
  steps: z.array(step).min(1).max(10),
  machine
}

export async function machineAct(ports: Ports, scope: LookScope, input: { steps: MachineStep[]; machine?: string }, live: () => boolean) {
  const { db, registry } = ports
  if ((scope.acts ?? 0) >= ACTS_PER_TURN) throw new Error(`Лимит хода — ${ACTS_PER_TURN} серий действий. Расскажи, что сделано, и спроси, продолжать ли.`)
  const agent = await machineWith(ports, scope, 'control', input.machine)
  const actor = { userId: scope.userId, conversationId: scope.conversationId, admin: false }
  const seen = ports.batchAgentId ? scope.batchScreens?.get(agent.id) : scope.screen?.agentId === agent.id ? scope.screen : undefined
  const pointed = input.steps.flatMap(item => 'x' in item ? 'toX' in item ? [item, { x: item.toX, y: item.toY }] : [item] : [])
  // A click chosen on an unseen or older screen could land anywhere.
  if (pointed.length && !seen) throw new Error('Сначала посмотри на экран этого компьютера: machine_look, source screen.')
  if (seen && pointed.some(point => point.x >= seen.width || point.y >= seen.height)) throw new Error(`Координаты вне снимка ${seen.width}×${seen.height}.`)
  scope.acts = (scope.acts ?? 0) + 1
  // The model points at the picture it saw; the agent expects coordinates of the frame it captured.
  const point = (x: number, y: number) => ({
    x: Math.min(seen!.frameWidth - 1, Math.round(x * seen!.frameWidth / seen!.width)),
    y: Math.min(seen!.frameHeight - 1, Math.round(y * seen!.frameHeight / seen!.height))
  })
  const send = (body: object) => executeScreen(db, registry, actor, agent.id, 'screen.input', body)
  let done = 0
  try {
    for (const item of input.steps) {
      if (!live()) throw new Error('Ход остановлен.')
      if (item.do === 'wait') await delay(item.ms)
      else if (item.do === 'click') for (let i = 0; i < (item.count ?? 1); i++) await send({ type: 'click', ...point(item.x, item.y), button: item.button ?? 'left' })
      else if (item.do === 'move') await send({ type: 'move', ...point(item.x, item.y) })
      else if (item.do === 'scroll') await send({ type: 'scroll', ...point(item.x, item.y), dx: item.dx ?? 0, dy: item.dy ?? 0 })
      else if (item.do === 'key') await send({ type: 'key', key: item.key })
      else if (item.do === 'text') await send({ type: 'text', text: item.text })
      else {
        await send({ type: 'down', ...point(item.x, item.y), button: 'left' })
        // Never leave the user's mouse button pressed, whatever happens in the middle.
        try { await send({ type: 'move', ...point(item.toX, item.toY) }) }
        finally { await send({ type: 'up', ...point(item.toX, item.toY), button: 'left' }) }
      }
      done++
    }
    if (!live()) throw new Error('Ход остановлен.')
    await delay(300)
    return { machine: agent.name, done, image: await shootScreen(ports, scope, agent.id) }
  } catch (error) {
    // The screen may have changed: the next pointed step needs a new picture.
    scope.batchScreens?.delete(agent.id)
    scope.screen = undefined
    const code = error instanceof Error ? error.message : ''
    const reason = senseReasons[code] ?? (/^[А-ЯЁ]/.test(code) ? code : 'Не удалось выполнить действие.')
    throw new Error(`Выполнено шагов: ${done} из ${input.steps.length}. ${code === 'screen_failed' ? 'Компьютер не принял ввод: на Mac разрешите агенту «Универсальный доступ», в Linux нужен сеанс X11.' : reason}`)
  }
}
