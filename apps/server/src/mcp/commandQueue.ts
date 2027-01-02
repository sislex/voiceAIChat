import type { QueueAction, QueueContext, QueueRun } from '@sislexa/agent-contracts'
import { trimToolOutput } from '@voicechat/shared'
import { z } from 'zod'
import type { MachinesService } from '../machines/service.js'

export function queueKind(command: string) {
  let heavy = false
  for (const part of command.split(/[;&|\n]+/)) {
    const words = part.match(/(?:[^\s'"]+|'[^']*'|"[^"]*")+/g)?.map(word => word.replace(/^(['"])(.*)\1$/, '$2')) ?? []
    while (/^(?:env|time|[A-Za-z_]\w*=.*)$/.test(words[0])) words.shift()
    const executable = () => words.shift()?.split(/[\\/]/).pop()?.replace(/\.cmd$/, '')
    let name = executable()
    if (name === 'test' && /^-[a-zA-Z]$/.test(words[0])) continue // Shell predicate, e.g. test -f package.json
    if (name && /^(npm|npx|pnpm|yarn|bun|bunx)$/.test(name)) {
      while (words.length && /^(?:-|run$|run-script$|exec$|dlx$)/.test(words[0])) {
        if (/^(?:-w|--workspace|--prefix|-C|--filter)$/.test(words.shift()!)) words.shift()
      }
      if (words[0] === 'workspace') words.splice(0, 2)
      if (words[0] === 'run') words.shift()
      name = executable()
    }
    if (!name) continue
    if (/(^|:)(perf|performance|bench|benchmark)(:|$)/.test(name) ||
        (name === 'vitest' && words.includes('bench'))) return 'exclusive'
    if (/^(gate|test|vitest|tsc|build)(:|$)/.test(name)) heavy = true
  }
  return heavy ? 'heavy' : undefined
}

export const runContext = (run: string): QueueContext => ({ principal: 'kanban', scope: 'run:' + run })

const pending = (state: string) => ['queued', 'starting', 'running'].includes(state)
const identity = z.object({ jobId: z.string().min(1) })
const status = identity.extend({
  state: z.string(), position: z.number(), revision: z.number(),
  queueLength: z.number().optional(), waitingMs: z.number().optional(), runningMs: z.number().optional(),
  priority: z.number().optional(), exclusive: z.boolean().optional(),
  exitCode: z.number().nullable().optional(), reason: z.string().optional(), outputTail: z.string().optional()
})
const output = z.object({ data: z.string(), position: z.number(), next: z.number(), truncated: z.boolean(), done: z.boolean() })

export async function cancelRunJobs(machines: MachinesService, run: string) {
  const context = runContext(run)
  const list = z.object({ jobs: z.array(identity.extend({ state: z.string() })) })
  await Promise.all([...machines.onlineIds()].map(async id => {
    if (!machines.capabilitiesOf(id)?.commandQueue) return
    const { jobs } = list.parse(await machines.queue(id, context, { action: 'list' }))
    await Promise.all(jobs.filter(j => pending(j.state)).map(j => machines.queue(id, context, { action: 'cancel', jobId: j.jobId })))
  }))
}

const reply = (text: string, isError = false) => ({ content: [{ type: 'text' as const, text }], isError })
const hint = 'Не запускай команду повторно. Проверь queue_status по jobId на той же машине.'

export function queueClient(machines: MachinesService, id: string, context: QueueContext, limit: number, mask: (s: string) => string) {
  const send = (action: QueueAction) => machines.queue(id, context, action)
  function report(job: z.infer<typeof status>) {
    const { outputTail, ...summary } = job
    const active = pending(job.state)
    const success = job.state === 'completed' && job.exitCode === 0
    const log = outputTail ? '\n' + trimToolOutput(mask(outputTail), limit).text : ''
    return reply(mask(JSON.stringify(summary)) + log + (active ? '\n' + hint : ''), !active && !success)
  }
  async function inspect(action: 'status' | 'cancel' | 'output', jobId: string, position?: number) {
    if (action !== 'output') return report(status.parse(await send({ action, jobId })))
    const page = output.parse(await send({ action, jobId, position }))
    // The agent's cursor counts bytes. Keep UTF-16 surrogate pairs together.
    let end = limit
    if (page.data.length > end && /[\uD800-\uDBFF]/.test(page.data[end - 1])) end++
    const data = page.data.slice(0, end)
    const more = data.length < page.data.length
    const next = more ? page.position + Buffer.byteLength(data) : page.next
    return reply(JSON.stringify({ ...page, data: mask(data), next, done: page.done && !more }))
  }
  async function run(job: QueueRun, waitMs: number, cancelled?: () => Promise<boolean>) {
    const deadline = Date.now() + waitMs
    if (await cancelled?.()) return reply('Ран отменён. Команда не запущена.', true)
    const { jobId } = identity.parse(await send({ action: 'run', job }))
    try {
      // A cancellation frame can race submission, including across a Core restart.
      if (await cancelled?.()) return await inspect('cancel', jobId)
      let current = status.parse(await send({ action: 'status', jobId }))
      while (pending(current.state) && Date.now() < deadline) {
        const previous = current.revision
        current = status.parse(await send({ action: 'wait', jobId, revision: previous, waitMs: Math.max(0, deadline - Date.now()) }))
        if (previous === current.revision) break
      }
      return report(current)
    } catch {
      return reply(JSON.stringify({ jobId, state: 'unknown' }) + '\n' + hint, true)
    }
  }
  return { run, inspect }
}
